from __future__ import annotations

import asyncio
import base64
import io
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps

from . import dadian, gpt_qc
from .config import FRONTEND_DIST, GALLERY_DIR, REVERSE_DIR, THUMBS_DIR, ensure_dirs
from .db import get_conn, get_settings, init_db, mask_key, new_id, now_iso, update_settings
from .image_gen import (
    _clamp_mengma_1k_size,
    fetch_all_channel_quotas,
    fetch_channel_quota,
    get_storage_usage,
    prepare_reference_image,
    run_generation_job,
    test_image_channel,
)
from .llm_client import (
    EXTRACT_DADIAN_SYSTEM,
    REVERSE_FULL_SYSTEM,
    REVERSE_STYLE_SYSTEM,
    complete_llm,
    extract_prompt_card,
    parse_json_block,
    stream_llm,
    test_llm_provider,
)
from .security import CFAccessMiddleware


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_dirs()
    init_db()
    yield


app = FastAPI(title="永乐画坊 · Yongle Studio", version="1.0.0", lifespan=lifespan)
app.add_middleware(CFAccessMiddleware)

# 保存后台任务引用防止 GC
_BG_TASKS: set[asyncio.Task] = set()


def _track_task(coro) -> asyncio.Task:
    task = asyncio.create_task(coro)
    _BG_TASKS.add(task)
    task.add_done_callback(_BG_TASKS.discard)
    return task


def _serialize_llm(r) -> dict[str, Any]:
    return {
        "id": r["id"],
        "name": r["name"],
        "protocol": r["protocol"],
        "base_url": r["base_url"],
        "api_key_masked": mask_key(r["api_key"]),
        "has_key": bool((r["api_key"] or "").strip()),
        "models": json.loads(r["models_json"] or "[]"),
        "default_model": r["default_model"],
        "supports_vision": bool(r["supports_vision"]),
        "extra_headers": json.loads(r["extra_headers_json"] or "{}"),
        "system_prompt_override": r["system_prompt_override"] or "",
        "enabled": bool(r["enabled"]),
        "sort_order": r["sort_order"],
    }


def _serialize_channel(r) -> dict[str, Any]:
    return {
        "id": r["id"],
        "name": r["name"],
        "adapter": r["adapter"],
        "base_url": r["base_url"],
        "api_key_masked": mask_key(r["api_key"]),
        "has_key": bool((r["api_key"] or "").strip()),
        "models": json.loads(r["models_json"] or "[]"),
        "default_model": r["default_model"],
        "config": json.loads(r["config_json"] or "{}"),
        "proxy_url": r["proxy_url"] or "",
        "note": r["note"] or "",
        "expires_at": r["expires_at"] or "",
        "enabled": bool(r["enabled"]),
        "sort_order": r["sort_order"],
    }


def _resolve_llm(provider_id: str | None, model: str | None, require_vision: bool = False) -> tuple[dict[str, Any], str]:
    con = get_conn()
    try:
        if provider_id:
            row = con.execute("SELECT * FROM llm_providers WHERE id=? AND enabled=1", (provider_id,)).fetchone()
        else:
            settings = get_settings()
            pref = settings.get("default_vision_llm_id" if require_vision else "default_chat_llm_id", "")
            pid, pmod = (pref.split("::", 1) + [""])[:2] if "::" in pref else (pref, "")
            row = None
            if pid:
                row = con.execute("SELECT * FROM llm_providers WHERE id=? AND enabled=1", (pid,)).fetchone()
                if row and not model and pmod:
                    model = pmod
            if not row:
                q = "SELECT * FROM llm_providers WHERE enabled=1" + (" AND supports_vision=1" if require_vision else "") + " ORDER BY sort_order LIMIT 1"
                row = con.execute(q).fetchone()
        if not row:
            raise HTTPException(400, "未找到可用的 LLM 渠道，请先在设置页启用")
        prov = dict(row)
        target_model = model or prov["default_model"]
        if not target_model:
            mods = json.loads(prov["models_json"] or "[]")
            target_model = mods[0]["id"] if mods else ""
        if not target_model:
            raise HTTPException(400, "该 LLM 渠道未配置模型 ID")
        return prov, target_model
    finally:
        con.close()


# ==============================================================================
# 基础与健康检查
# ==============================================================================
@app.get("/api/health")
async def health():
    return {"ok": True, "app": "yongle-studio", "version": "1.0.0"}


@app.get("/api/me")
async def me(request: Request):
    return {
        "email": getattr(request.state, "user_email", "owner"),
        "storage": get_storage_usage(),
    }


# ==============================================================================
# 设置与渠道管理（扁平单页工作区）
# ==============================================================================
@app.get("/api/settings")
async def api_get_settings():
    con = get_conn()
    try:
        llms = [_serialize_llm(r) for r in con.execute("SELECT * FROM llm_providers ORDER BY sort_order, created_at").fetchall()]
        chs = [_serialize_channel(r) for r in con.execute("SELECT * FROM image_channels ORDER BY sort_order, created_at").fetchall()]
    finally:
        con.close()
    return {
        "settings": get_settings(),
        "llm_providers": llms,
        "image_channels": chs,
        "storage": get_storage_usage(),
    }


@app.put("/api/settings")
async def api_update_settings(payload: dict[str, Any] = Body(...)):
    allowed = {
        "expert_system_prompt",
        "webp_quality",
        "gallery_quota_mb",
        "apply_beauty_clean",
        "default_chat_llm_id",
        "default_vision_llm_id",
        "default_image_channel_id",
        "default_image_model",
    }
    patch = {k: v for k, v in payload.items() if k in allowed}
    return {"settings": update_settings(patch)}


@app.post("/api/llm-providers")
async def api_create_llm(payload: dict[str, Any] = Body(...)):
    pid = new_id("llm")
    ts = now_iso()
    models = payload.get("models") or []
    default_model = payload.get("default_model") or (models[0]["id"] if models else "")
    con = get_conn()
    try:
        con.execute(
            """
            INSERT INTO llm_providers(
                id, name, protocol, base_url, api_key, models_json, default_model,
                supports_vision, extra_headers_json, system_prompt_override, enabled, sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                (payload.get("name") or "新 LLM 渠道").strip(),
                payload.get("protocol") or "openai_chat",
                (payload.get("base_url") or "").strip(),
                (payload.get("api_key") or "").strip(),
                json.dumps(models, ensure_ascii=False),
                default_model,
                1 if payload.get("supports_vision", True) else 0,
                json.dumps(payload.get("extra_headers") or {}, ensure_ascii=False),
                payload.get("system_prompt_override") or "",
                1 if payload.get("enabled", True) else 0,
                int(payload.get("sort_order") or 50),
                ts,
                ts,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM llm_providers WHERE id=?", (pid,)).fetchone()
        return _serialize_llm(row)
    finally:
        con.close()


@app.put("/api/llm-providers/{pid}")
async def api_update_llm(pid: str, payload: dict[str, Any] = Body(...)):
    con = get_conn()
    try:
        old = con.execute("SELECT * FROM llm_providers WHERE id=?", (pid,)).fetchone()
        if not old:
            raise HTTPException(404, "LLM 渠道不存在")
        api_key = old["api_key"]
        if payload.get("api_key") is not None and str(payload.get("api_key")).strip() != "":
            api_key = str(payload["api_key"]).strip()
        models_json = json.dumps(payload["models"], ensure_ascii=False) if "models" in payload else old["models_json"]
        extra_json = json.dumps(payload["extra_headers"], ensure_ascii=False) if "extra_headers" in payload else old["extra_headers_json"]
        con.execute(
            """
            UPDATE llm_providers
            SET name=?, protocol=?, base_url=?, api_key=?, models_json=?, default_model=?,
                supports_vision=?, extra_headers_json=?, system_prompt_override=?, enabled=?, updated_at=?
            WHERE id=?
            """,
            (
                (payload.get("name") if "name" in payload else old["name"]).strip(),
                payload.get("protocol") or old["protocol"],
                (payload.get("base_url") if "base_url" in payload else old["base_url"]).strip(),
                api_key,
                models_json,
                payload.get("default_model") if "default_model" in payload else old["default_model"],
                1 if payload.get("supports_vision", bool(old["supports_vision"])) else 0,
                extra_json,
                payload.get("system_prompt_override") if "system_prompt_override" in payload else old["system_prompt_override"],
                1 if payload.get("enabled", bool(old["enabled"])) else 0,
                now_iso(),
                pid,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM llm_providers WHERE id=?", (pid,)).fetchone()
        return _serialize_llm(row)
    finally:
        con.close()


@app.delete("/api/llm-providers/{pid}")
async def api_delete_llm(pid: str):
    con = get_conn()
    try:
        con.execute("DELETE FROM llm_providers WHERE id=?", (pid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@app.post("/api/llm-providers/{pid}/test")
async def api_test_llm(pid: str, payload: dict[str, Any] = Body(default={})):
    con = get_conn()
    try:
        row = con.execute("SELECT * FROM llm_providers WHERE id=?", (pid,)).fetchone()
        if not row:
            raise HTTPException(404, "LLM 渠道不存在")
        prov = dict(row)
    finally:
        con.close()
    return await test_llm_provider(prov, payload.get("model"))


@app.post("/api/image-channels")
async def api_create_channel(payload: dict[str, Any] = Body(...)):
    cid = new_id("ch")
    ts = now_iso()
    models = payload.get("models") or []
    con = get_conn()
    try:
        con.execute(
            """
            INSERT INTO image_channels(
                id, name, adapter, base_url, api_key, models_json, default_model,
                config_json, proxy_url, note, expires_at, enabled, sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                cid,
                (payload.get("name") or "新渠道").strip(),
                payload.get("adapter") or "openai_compat",
                (payload.get("base_url") or "").strip(),
                (payload.get("api_key") or "").strip(),
                json.dumps(models, ensure_ascii=False),
                payload.get("default_model") or (models[0]["id"] if models else ""),
                json.dumps(payload.get("config") or {"max_n": 4}, ensure_ascii=False),
                (payload.get("proxy_url") or "").strip(),
                payload.get("note") or "",
                payload.get("expires_at") or "",
                1 if payload.get("enabled", True) else 0,
                int(payload.get("sort_order") or 50),
                ts,
                ts,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM image_channels WHERE id=?", (cid,)).fetchone()
        return _serialize_channel(row)
    finally:
        con.close()


@app.put("/api/image-channels/{cid}")
async def api_update_channel(cid: str, payload: dict[str, Any] = Body(...)):
    con = get_conn()
    try:
        old = con.execute("SELECT * FROM image_channels WHERE id=?", (cid,)).fetchone()
        if not old:
            raise HTTPException(404, "生图渠道不存在")
        api_key = old["api_key"]
        if payload.get("api_key") is not None and str(payload.get("api_key")).strip() != "":
            api_key = str(payload["api_key"]).strip()
        models_json = json.dumps(payload["models"], ensure_ascii=False) if "models" in payload else old["models_json"]
        cfg_json = json.dumps(payload["config"], ensure_ascii=False) if "config" in payload else old["config_json"]
        con.execute(
            """
            UPDATE image_channels
            SET name=?, adapter=?, base_url=?, api_key=?, models_json=?, default_model=?,
                config_json=?, proxy_url=?, note=?, expires_at=?, enabled=?, sort_order=?, updated_at=?
            WHERE id=?
            """,
            (
                (payload.get("name") if "name" in payload else old["name"]).strip(),
                payload.get("adapter") or old["adapter"],
                (payload.get("base_url") if "base_url" in payload else old["base_url"]).strip(),
                api_key,
                models_json,
                payload.get("default_model") if "default_model" in payload else old["default_model"],
                cfg_json,
                (payload.get("proxy_url") if "proxy_url" in payload else old["proxy_url"]).strip(),
                payload.get("note") if "note" in payload else old["note"],
                payload.get("expires_at") if "expires_at" in payload else old["expires_at"],
                1 if payload.get("enabled", bool(old["enabled"])) else 0,
                int(payload["sort_order"]) if "sort_order" in payload and payload["sort_order"] is not None else old["sort_order"],
                now_iso(),
                cid,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM image_channels WHERE id=?", (cid,)).fetchone()
        return _serialize_channel(row)
    finally:
        con.close()


@app.delete("/api/image-channels/{cid}")
async def api_delete_channel(cid: str):
    con = get_conn()
    try:
        con.execute("DELETE FROM image_channels WHERE id=?", (cid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@app.post("/api/image-channels/{cid}/test")
async def api_test_channel(cid: str):
    con = get_conn()
    try:
        row = con.execute("SELECT * FROM image_channels WHERE id=?", (cid,)).fetchone()
        if not row:
            raise HTTPException(404, "生图渠道不存在")
        ch = dict(row)
    finally:
        con.close()
    return await test_image_channel(ch)


@app.get("/api/image-channels/quotas")
async def api_image_channel_quotas(force: bool = False):
    con = get_conn()
    try:
        rows = [dict(r) for r in con.execute("SELECT * FROM image_channels ORDER BY sort_order, created_at").fetchall()]
    finally:
        con.close()
    quotas = await fetch_all_channel_quotas(rows, force=force)
    return {"quotas": quotas}


@app.get("/api/image-channels/{cid}/quota")
async def api_image_channel_quota(cid: str, force: bool = True):
    con = get_conn()
    try:
        row = con.execute("SELECT * FROM image_channels WHERE id=?", (cid,)).fetchone()
        if not row:
            raise HTTPException(404, "生图渠道不存在")
        ch = dict(row)
    finally:
        con.close()
    return await fetch_channel_quota(ch, force=force)


# ==============================================================================
# 永乐大典（词库管理 + 禁词表 + 随机摇一摇）
# ==============================================================================
@app.get("/api/dadian/summary")
async def api_dadian_summary():
    return dadian.get_summary()


@app.get("/api/dadian/items")
async def api_dadian_items(
    lib: str | None = None,
    q: str | None = None,
    nsfw_max: int | None = None,
    state: str = "active",
    limit: int = Query(60, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return dadian.list_items(lib=lib, q=q, nsfw_max=nsfw_max, state=state, limit=limit, offset=offset)


@app.post("/api/dadian/items")
async def api_dadian_create(payload: dict[str, Any] = Body(...)):
    try:
        return dadian.create_item(payload)
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.put("/api/dadian/items/{item_id}")
async def api_dadian_update(item_id: int, payload: dict[str, Any] = Body(...)):
    try:
        return dadian.update_item(item_id, payload)
    except KeyError:
        raise HTTPException(404, "词条不存在")
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.delete("/api/dadian/items/{item_id}")
async def api_dadian_delete(item_id: int):
    dadian.delete_item(item_id)
    return {"ok": True}


@app.get("/api/dadian/banned")
async def api_dadian_banned():
    return {"items": dadian.list_banned_words()}


@app.post("/api/dadian/banned")
async def api_dadian_add_banned(payload: dict[str, Any] = Body(...)):
    try:
        return {"items": dadian.add_banned_word(payload.get("word", ""), payload.get("note", ""))}
    except Exception as exc:
        raise HTTPException(400, str(exc))


@app.delete("/api/dadian/banned/{word}")
async def api_dadian_del_banned(word: str):
    return {"items": dadian.remove_banned_word(word)}


@app.post("/api/dadian/roll")
async def api_dadian_roll(payload: dict[str, Any] = Body(default={})):
    settings = get_settings()
    apply_clean = settings.get("apply_beauty_clean", "1") == "1"
    rolled = dadian.roll_prompt(
        main_scene=payload.get("main_scene") or None,
        nsfw_cap=int(payload.get("nsfw_cap") or 0),
        dialect=payload.get("dialect") or "zh",
        style_hint=payload.get("style_hint") or None,
        apply_clean=apply_clean,
    )
    if payload.get("ai_polish"):
        prov, model = _resolve_llm(payload.get("llm_provider_id"), payload.get("llm_model"))
        sys_prompt = prov.get("system_prompt_override") or settings["expert_system_prompt"]
        dialect_note = "请输出 Danbooru 英文逗号分隔 Tag" if rolled["dialect"] == "en_tag" else "请输出流畅细腻的简体中文完整画面描述"
        user_msg = (
            f"请把下面这套从【永乐大典】随机抽取的组合润色成一段极富画面感、自然连贯的生图提示词。\n"
            f"抽取零件：{json.dumps(rolled['parts'], ensure_ascii=False)}\n"
            f"基础草稿：{rolled['prompt']}\n"
            f"要求：{dialect_note}，把最终提示词放进 ```prompt ... ``` 代码块中。"
        )
        raw = await complete_llm(prov, model, sys_prompt, [{"role": "user", "text": user_msg}], max_tokens=4096)
        card = (extract_prompt_card(raw) or raw).strip()
        if apply_clean and card:
            card, _ = dadian.beauty_clean(card)
        if card:
            qc_res = gpt_qc.qc_prompt(card, auto_fix=True)
            rolled["raw_prompt"] = rolled["prompt"]
            rolled["prompt"] = qc_res["prompt"]
            rolled["polished_by"] = model
            rolled["qc"] = {
                "level_before": qc_res["level_before"],
                "level_after": qc_res["level_after"],
                "fixed": qc_res["fixed"],
                "findings_before": qc_res["findings_before"],
                "findings_after": qc_res["findings_after"],
                "summary": qc_res["summary"],
            }
    return rolled


@app.post("/api/prompt/qc")
async def api_prompt_qc(payload: dict[str, Any] = Body(...)):
    """对提示词执行 gpt_qc 确定性质检（默认自动修复中/高风险词与缺失槽位）。"""
    text = (payload.get("prompt") or "").strip()
    if not text:
        raise HTTPException(400, "提示词不能为空")
    auto_fix = bool(payload.get("auto_fix", True))
    return gpt_qc.qc_prompt(text, auto_fix=auto_fix)


# ==============================================================================
# 提示词专家多轮对话（SSE 流式 + 自动注入永乐大典语料）
# ==============================================================================
@app.get("/api/conversations")
async def api_list_conversations():
    con = get_conn()
    try:
        rows = con.execute("SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 40").fetchall()
        return {"items": [dict(r) for r in rows]}
    finally:
        con.close()


@app.post("/api/conversations")
async def api_create_conversation(payload: dict[str, Any] = Body(default={})):
    cid = new_id("conv")
    ts = now_iso()
    con = get_conn()
    try:
        con.execute(
            "INSERT INTO conversations(id, title, llm_provider_id, llm_model, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)",
            (
                cid,
                (payload.get("title") or "新创作对话").strip()[:40],
                payload.get("llm_provider_id") or "",
                payload.get("llm_model") or "",
                ts,
                ts,
            ),
        )
        con.commit()
        return dict(con.execute("SELECT * FROM conversations WHERE id=?", (cid,)).fetchone())
    finally:
        con.close()


@app.get("/api/conversations/{cid}/messages")
async def api_get_messages(cid: str):
    con = get_conn()
    try:
        rows = con.execute(
            "SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC", (cid,)
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["meta"] = json.loads(d.pop("meta_json") or "{}")
            out.append(d)
        return {"items": out}
    finally:
        con.close()


@app.delete("/api/conversations/{cid}")
async def api_delete_conversation(cid: str):
    con = get_conn()
    try:
        con.execute("DELETE FROM conversations WHERE id=?", (cid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@app.post("/api/chat/stream")
async def api_chat_stream(payload: dict[str, Any] = Body(...)):
    conv_id = payload.get("conversation_id")
    user_text = (payload.get("message") or "").strip()
    if not user_text:
        raise HTTPException(400, "消息不能为空")
    nsfw_cap = int(payload.get("nsfw_cap") or 1)
    use_dadian = bool(payload.get("use_dadian", True))
    prov, model = _resolve_llm(payload.get("llm_provider_id"), payload.get("llm_model"))
    settings = get_settings()

    con = get_conn()
    try:
        if not conv_id:
            conv_id = new_id("conv")
            ts = now_iso()
            con.execute(
                "INSERT INTO conversations(id, title, llm_provider_id, llm_model, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)",
                (conv_id, user_text[:24], prov["id"], model, ts, ts),
            )
        else:
            con.execute(
                "UPDATE conversations SET llm_provider_id=?, llm_model=?, updated_at=? WHERE id=?",
                (prov["id"], model, now_iso(), conv_id),
            )
        con.execute(
            "INSERT INTO messages(id, conversation_id, role, content, meta_json, created_at) VALUES(?, ?, 'user', ?, '{}', ?)",
            (new_id("msg"), conv_id, user_text, now_iso()),
        )
        con.commit()
        hist_rows = con.execute(
            "SELECT role, content FROM messages WHERE conversation_id=? ORDER BY created_at ASC", (conv_id,)
        ).fetchall()
    finally:
        con.close()

    # 仅保留最近 14 条消息控制上下文
    hist = [{"role": r["role"], "text": r["content"]} for r in hist_rows[-14:]]

    dadian_ctx = dadian.retrieve_context_for_chat(user_text, nsfw_cap=nsfw_cap) if use_dadian else {"picked": {}, "context_text": ""}
    base_sys = prov.get("system_prompt_override") or settings["expert_system_prompt"]
    if dadian_ctx["context_text"]:
        full_sys = f"{base_sys}\n\n## 当前【永乐大典】参考素材（可自然融合吸收，也可自由延展）\n{dadian_ctx['context_text']}"
    else:
        full_sys = base_sys

    async def event_gen():
        yield f"data: {json.dumps({'type': 'meta', 'conversation_id': conv_id, 'model': model, 'dadian': dadian_ctx['picked']}, ensure_ascii=False)}\n\n"
        acc: list[str] = []
        try:
            async for delta in stream_llm(prov, model, full_sys, hist, max_tokens=2200):
                acc.append(delta)
                yield f"data: {json.dumps({'type': 'delta', 'text': delta}, ensure_ascii=False)}\n\n"
            full_text = "".join(acc).strip()
            prompt_card = extract_prompt_card(full_text)
            has_fenced_card = bool(prompt_card)
            if not prompt_card and full_text:
                # 兜底：若模型没套 ```prompt``` 围栏，同样对输出正文做质检，确保任何创作台 LLM 输出都不漏检
                prompt_card = full_text
            qc_meta: dict[str, Any] | None = None
            if prompt_card:
                if settings.get("apply_beauty_clean", "1") == "1":
                    prompt_card, _ = dadian.beauty_clean(prompt_card)
                # 创作台 LLM 生成的提示词强制经过 gpt_qc 质检并自动修复
                qc_res = gpt_qc.qc_prompt(prompt_card, auto_fix=True)
                prompt_card = qc_res["prompt"]
                if qc_res["fixed"]:
                    if has_fenced_card:
                        full_text = gpt_qc.replace_prompt_card_in_text(full_text, prompt_card)
                    else:
                        full_text = prompt_card
                qc_meta = {
                    "level_before": qc_res["level_before"],
                    "level_after": qc_res["level_after"],
                    "fixed": qc_res["fixed"],
                    "findings_before": qc_res["findings_before"],
                    "findings_after": qc_res["findings_after"],
                    "summary": qc_res["summary"],
                }
            meta = {"model": model, "prompt_card": prompt_card, "dadian": dadian_ctx["picked"], "qc": qc_meta}
            con2 = get_conn()
            try:
                con2.execute(
                    "INSERT INTO messages(id, conversation_id, role, content, meta_json, created_at) VALUES(?, ?, 'assistant', ?, ?, ?)",
                    (new_id("msg"), conv_id, full_text, json.dumps(meta, ensure_ascii=False), now_iso()),
                )
                con2.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now_iso(), conv_id))
                con2.commit()
            finally:
                con2.close()
            yield f"data: {json.dumps({'type': 'done', 'prompt_card': prompt_card, 'full_text': full_text, 'qc': qc_meta}, ensure_ascii=False)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)[:400]}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ==============================================================================
# 反推工坊（借鉴 HuanHua-Canvas：完整反推 + 画面风格提取/色卡 + 拆词入大典）
# ==============================================================================
@app.get("/api/reverse/records")
async def api_reverse_list(limit: int = Query(30, ge=1, le=100)):
    con = get_conn()
    try:
        rows = con.execute("SELECT * FROM reverse_records ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["anchors"] = json.loads(d.pop("anchors_json") or "[]")
            d["palette"] = json.loads(d.pop("palette_json") or "[]")
            out.append(d)
        return {"items": out}
    finally:
        con.close()


@app.get("/api/reverse/image/{filename}")
async def api_reverse_image(filename: str):
    safe = Path(filename).name
    p = REVERSE_DIR / safe
    if not p.is_file():
        raise HTTPException(404, "参考图不存在")
    return FileResponse(p, media_type="image/webp")


@app.delete("/api/reverse/records/{rid}")
async def api_reverse_delete(rid: str):
    con = get_conn()
    try:
        row = con.execute("SELECT image_filename FROM reverse_records WHERE id=?", (rid,)).fetchone()
        if row and row["image_filename"]:
            p = REVERSE_DIR / Path(row["image_filename"]).name
            if p.is_file():
                p.unlink(missing_ok=True)
        con.execute("DELETE FROM reverse_records WHERE id=?", (rid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@app.post("/api/reverse/analyze")
async def api_reverse_analyze(
    file: UploadFile | None = File(default=None),
    gallery_id: str | None = Form(default=None),
    mode: str = Form(default="full"),             # full | style
    target_format: str = Form(default="zh"),      # zh | en | en_tag
    focus_note: str = Form(default=""),
    llm_provider_id: str | None = Form(default=None),
    llm_model: str | None = Form(default=None),
):
    raw_bytes: bytes | None = None
    if file is not None:
        raw_bytes = await file.read()
    elif gallery_id:
        con = get_conn()
        try:
            g = con.execute("SELECT filename FROM gallery_items WHERE id=?", (gallery_id,)).fetchone()
            if not g:
                raise HTTPException(404, "画廊图片不存在")
            p = GALLERY_DIR / g["filename"]
            if not p.is_file():
                raise HTTPException(404, "图片文件已丢失")
            raw_bytes = p.read_bytes()
        finally:
            con.close()
    if not raw_bytes:
        raise HTTPException(400, "请先上传参考图或选择画廊图片")

    try:
        mime, b64, w, h = await asyncio.to_thread(prepare_reference_image, raw_bytes, 2048)
    except Exception as exc:
        raise HTTPException(400, f"无法解析图片: {exc}")

    # 存一张轻量预览图供反推历史查看
    rid = new_id("rev")
    rev_img_name = f"{rid}.webp"
    def _save_rev_thumb(data: bytes, dst: Path):
        with Image.open(io.BytesIO(data)) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((640, 640), Image.Resampling.LANCZOS)
            im.save(dst, format="WEBP", quality=80)
    await asyncio.to_thread(_save_rev_thumb, raw_bytes, REVERSE_DIR / rev_img_name)

    prov, model = _resolve_llm(llm_provider_id, llm_model, require_vision=True)
    sys_prompt = REVERSE_STYLE_SYSTEM if mode == "style" else REVERSE_FULL_SYSTEM
    fmt_map = {
        "zh": "简体中文完整自然语言描述",
        "en": "English natural language full prompt",
        "en_tag": "Danbooru English comma-separated tags",
    }
    user_instruction = f"输出格式要求：{fmt_map.get(target_format, fmt_map['zh'])}。"
    if focus_note.strip():
        user_instruction += f"\n用户补充复刻重点：{focus_note.strip()}"
    user_instruction += "\n请严格按要求仅输出合法 JSON。"

    raw_reply = await complete_llm(
        prov,
        model,
        sys_prompt,
        [{"role": "user", "text": user_instruction, "images": [{"mime": mime, "b64": b64}]}],
        max_tokens=4096,
        timeout=150.0,
    )

    parsed = parse_json_block(raw_reply)
    anchors: list[str] = []
    palette: list[str] = []
    prompt_text = ""
    uncertain = ""
    if isinstance(parsed, dict):
        anchors = [str(x) for x in (parsed.get("anchors") or [])][:8]
        palette = [str(x).upper() for x in (parsed.get("palette") or []) if isinstance(x, str) and x.startswith("#")][:8]
        prompt_text = str(parsed.get("prompt") or "").strip()
        uncertain = str(parsed.get("uncertain") or "").strip()
    if not prompt_text:
        prompt_text = raw_reply.strip()

    settings = get_settings()
    if settings.get("apply_beauty_clean", "1") == "1":
        prompt_text, _ = dadian.beauty_clean(prompt_text)

    ts = now_iso()
    con = get_conn()
    try:
        con.execute(
            """
            INSERT INTO reverse_records(
                id, mode, target_format, focus_note, llm_provider_id, llm_model,
                image_filename, image_w, image_h, anchors_json, palette_json, prompt, uncertain, raw_text, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rid, mode, target_format, focus_note.strip(), prov["id"], model,
                rev_img_name, w, h, json.dumps(anchors, ensure_ascii=False),
                json.dumps(palette, ensure_ascii=False), prompt_text, uncertain, raw_reply, ts,
            ),
        )
        con.commit()
    finally:
        con.close()

    return {
        "id": rid,
        "mode": mode,
        "target_format": target_format,
        "focus_note": focus_note.strip(),
        "llm_provider_id": prov["id"],
        "llm_model": model,
        "image_filename": rev_img_name,
        "image_w": w,
        "image_h": h,
        "anchors": anchors,
        "palette": palette,
        "prompt": prompt_text,
        "uncertain": uncertain,
        "created_at": ts,
    }


@app.post("/api/reverse/extract-dadian")
async def api_reverse_extract_dadian(payload: dict[str, Any] = Body(...)):
    prompt_text = (payload.get("prompt") or "").strip()
    if not prompt_text:
        raise HTTPException(400, "提示词为空")
    prov, model = _resolve_llm(payload.get("llm_provider_id"), payload.get("llm_model"))
    raw = await complete_llm(
        prov,
        model,
        EXTRACT_DADIAN_SYSTEM,
        [{"role": "user", "text": f"请拆解以下提示词为永乐大典词条：\n{prompt_text}"}],
        max_tokens=1500,
    )
    parsed = parse_json_block(raw)
    if not isinstance(parsed, list):
        raise HTTPException(502, "模型未返回可解析的词条列表，请重试")
    cleaned = []
    for item in parsed[:8]:
        if isinstance(item, dict) and item.get("lib") and item.get("name"):
            cleaned.append({
                "lib": str(item["lib"]).strip(),
                "name": str(item["name"]).strip()[:40],
                "text": str(item.get("text") or "").strip(),
                "tags": [str(t) for t in (item.get("tags") or [])][:6],
                "nsfw": dadian.guess_nsfw(str(item.get("text") or "")),
            })
    return {"candidates": cleaned}


# ==============================================================================
# 生图任务提交与轮询（支持纯文生图 + 皮皮参考图编辑）
# ==============================================================================
@app.post("/api/generate")
async def api_generate(
    channel_id: str = Form(...),
    model: str = Form(...),
    prompt: str = Form(...),
    negative_prompt: str = Form(default=""),
    size: str = Form(default="1024x1536"),
    resolution: str = Form(default="1k"),
    n: int = Form(default=1),
    steps: int | None = Form(default=None),
    seed: str = Form(default=""),
    nsfw: bool = Form(default=False),
    filter_small: bool = Form(default=True),
    response_format: str = Form(default="url"),
    gallery_ref_ids: str = Form(default="[]"),
    files: list[UploadFile] = File(default=[]),
):
    prompt = prompt.strip()
    if not prompt:
        raise HTTPException(400, "生图提示词不能为空")
    con = get_conn()
    try:
        ch = con.execute("SELECT * FROM image_channels WHERE id=? AND enabled=1", (channel_id,)).fetchone()
        if not ch:
            raise HTTPException(404, "生图渠道不存在或已停用")
        ch_d = dict(ch)
    finally:
        con.close()

    # 整理参考图（本地上传 + 画廊已有图）
    ref_images: list[tuple[str, str]] = []
    for f in files or []:
        raw = await f.read()
        if raw:
            mime, b64, _, _ = await asyncio.to_thread(prepare_reference_image, raw, 2048)
            ref_images.append((mime, b64))

    try:
        g_ids = json.loads(gallery_ref_ids or "[]")
    except Exception:
        g_ids = []
    if g_ids:
        con = get_conn()
        try:
            for gid in g_ids[:4]:
                g = con.execute("SELECT filename FROM gallery_items WHERE id=?", (gid,)).fetchone()
                if g:
                    p = GALLERY_DIR / g["filename"]
                    if p.is_file():
                        mime, b64, _, _ = await asyncio.to_thread(prepare_reference_image, p.read_bytes(), 2048)
                        ref_images.append((mime, b64))
        finally:
            con.close()

    # 提前校验各渠道规则，立刻给出友好报错
    if ch_d["adapter"] == "pipi":
        m_low = model.lower()
        if n < 1 or n > 4:
            raise HTTPException(400, "皮皮智绘单次张数严格限制 1–4 张")
        if m_low in ("grok-image-nsfw", "grok-imagine-nsfw") and ref_images:
            raise HTTPException(400, "grok-image-nsfw 仅支持 1K 纯文生图，不能附带参考图")
        if m_low in ("gpt-image", "gpt-image-1", "image-1", "gpt") and nsfw:
            raise HTTPException(400, "gpt-image 不支持 NSFW，请改选 grok-image-nsfw")
        if m_low == "grok-image" and nsfw and (ref_images or resolution == "2k"):
            raise HTTPException(400, "Grok 开启 NSFW 时仅支持 1K 纯文生图")
    elif ch_d["adapter"] == "magius":
        if len(ref_images) > 4:
            raise HTTPException(400, "Magius 最多支持 4 张参考图")
    elif ch_d["adapter"] == "mengma":
        if len(ref_images) > 4:
            raise HTTPException(400, "MengMa 最多支持 4 张参考图")
        size = _clamp_mengma_1k_size(size)
        resolution = "1k"
    elif ch_d["adapter"] == "latent_moss":
        if len(prompt) > 2000:
            raise HTTPException(400, "Latent MOSS-Image 提示词上限为 2000 字符")
        if steps is not None and (steps < 4 or steps > 8):
            raise HTTPException(400, "Latent MOSS-Image 步数限制为 4–8 步（默认 4 步）")
        if seed.strip() != "":
            try:
                sv = int(seed.strip())
                if sv < 0 or sv > 9007199254740991:
                    raise ValueError
            except ValueError:
                raise HTTPException(400, "Seed 必须为 0–9007199254740991 之间的整数")

    job_id = new_id("job")
    ts = now_iso()
    params = {
        "negative_prompt": negative_prompt.strip(),
        "size": size.strip(),
        "resolution": resolution.strip(),
        "n": n,
        "steps": steps,
        "seed": seed.strip(),
        "nsfw": nsfw,
        "filter_small": filter_small,
        "response_format": response_format.strip(),
        "ref_count": len(ref_images),
    }
    con = get_conn()
    try:
        # 顺手清理超过 10 分钟未被消费的残留失败任务，确保历史列表零垃圾
        con.execute(
            "DELETE FROM jobs WHERE status='failed' AND updated_at < datetime('now', '-10 minutes')"
        )
        con.execute(
            """
            INSERT INTO jobs(id, status, stage, channel_id, channel_name, model, prompt, params_json, result_ids_json, error, duration_ms, created_at, updated_at)
            VALUES(?, 'queued', '已进入队列...', ?, ?, ?, ?, ?, '[]', '', 0, ?, ?)
            """,
            (job_id, ch_d["id"], ch_d["name"], model, prompt, json.dumps(params, ensure_ascii=False), ts, ts),
        )
        con.commit()
    finally:
        con.close()

    _track_task(run_generation_job(job_id, ref_images))
    return {"job_id": job_id, "status": "queued"}


@app.get("/api/jobs")
async def api_list_jobs(limit: int = Query(15, ge=1, le=50)):
    con = get_conn()
    try:
        # 报错任务不记入生图记录，仅返回排队中/运行中/已完成的任务
        rows = con.execute(
            "SELECT * FROM jobs WHERE status != 'failed' ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["params"] = json.loads(d.pop("params_json") or "{}")
            result_ids = json.loads(d.pop("result_ids_json") or "[]")
            d["result_ids"] = result_ids
            if result_ids:
                ph = ",".join("?" for _ in result_ids)
                g_rows = con.execute(f"SELECT * FROM gallery_items WHERE id IN ({ph})", result_ids).fetchall()
                d["results"] = [_serialize_gallery(g) for g in g_rows]
            else:
                d["results"] = []
            out.append(d)
        return {"items": out}
    finally:
        con.close()


@app.delete("/api/jobs/failed")
async def api_clear_failed_jobs():
    con = get_conn()
    try:
        cur = con.execute("DELETE FROM jobs WHERE status='failed'")
        con.commit()
        return {"ok": True, "removed": cur.rowcount}
    finally:
        con.close()


@app.get("/api/jobs/{job_id}")
async def api_get_job(job_id: str, consume_failed: bool = False):
    con = get_conn()
    try:
        r = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not r:
            raise HTTPException(404, "任务不存在")
        d = dict(r)
        d["params"] = json.loads(d.pop("params_json") or "{}")
        result_ids = json.loads(d.pop("result_ids_json") or "[]")
        d["result_ids"] = result_ids
        if result_ids:
            ph = ",".join("?" for _ in result_ids)
            g_rows = con.execute(f"SELECT * FROM gallery_items WHERE id IN ({ph})", result_ids).fetchall()
            d["results"] = [_serialize_gallery(g) for g in g_rows]
        else:
            d["results"] = []
        if consume_failed and d.get("status") == "failed":
            con.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            con.commit()
        return d
    finally:
        con.close()


# ==============================================================================
# 画廊（查看、筛选、收藏、回收站、原图/缩略图下载、空间配额）
# ==============================================================================
def _serialize_gallery(r) -> dict[str, Any]:
    d = dict(r)
    d["favorite"] = bool(d["favorite"])
    d["nsfw"] = bool(d["nsfw"])
    d["params"] = json.loads(d.pop("params_json") or "{}")
    d["image_url"] = f"/api/gallery/{d['id']}/image"
    d["thumb_url"] = f"/api/gallery/{d['id']}/thumb"
    return d


@app.get("/api/gallery")
async def api_gallery_list(
    channel_id: str | None = None,
    model: str | None = None,
    favorite: bool | None = None,
    trash: bool = False,
    q: str | None = None,
    limit: int = Query(60, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    con = get_conn()
    try:
        where = ["deleted_at IS NOT NULL" if trash else "deleted_at IS NULL"]
        params: list[Any] = []
        if channel_id:
            where.append("channel_id = ?")
            params.append(channel_id)
        if model:
            where.append("model = ?")
            params.append(model)
        if favorite:
            where.append("favorite = 1")
        if q:
            like = f"%{q.strip()}%"
            where.append("(prompt LIKE ? OR model LIKE ? OR channel_name LIKE ?)")
            params.extend([like, like, like])
        wsql = " AND ".join(where)
        total = con.execute(f"SELECT COUNT(*) FROM gallery_items WHERE {wsql}", params).fetchone()[0]
        rows = con.execute(
            f"SELECT * FROM gallery_items WHERE {wsql} ORDER BY created_at DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        trash_count = con.execute("SELECT COUNT(*) FROM gallery_items WHERE deleted_at IS NOT NULL").fetchone()[0]
        return {
            "total": total,
            "trash_count": trash_count,
            "storage": get_storage_usage(),
            "items": [_serialize_gallery(r) for r in rows],
        }
    finally:
        con.close()


@app.get("/api/gallery/{gid}/image")
async def api_gallery_image(gid: str, download: bool = False):
    con = get_conn()
    try:
        r = con.execute("SELECT filename FROM gallery_items WHERE id=?", (gid,)).fetchone()
    finally:
        con.close()
    if not r:
        raise HTTPException(404, "图片不存在")
    p = (GALLERY_DIR / r["filename"]).resolve()
    if not p.is_relative_to(GALLERY_DIR) or not p.is_file():
        raise HTTPException(404, "图片文件不存在")
    headers = {"Cache-Control": "public, max-age=31536000, immutable"}
    if download:
        return FileResponse(p, media_type="image/webp", filename=f"{gid}.webp", headers=headers)
    return FileResponse(p, media_type="image/webp", headers=headers)


@app.get("/api/gallery/{gid}/thumb")
async def api_gallery_thumb(gid: str):
    con = get_conn()
    try:
        r = con.execute("SELECT thumb_filename, filename FROM gallery_items WHERE id=?", (gid,)).fetchone()
    finally:
        con.close()
    if not r:
        raise HTTPException(404, "缩略图不存在")
    tp = (THUMBS_DIR / Path(r["thumb_filename"]).name).resolve()
    if tp.is_file():
        return FileResponse(tp, media_type="image/webp", headers={"Cache-Control": "public, max-age=31536000, immutable"})
    fp = (GALLERY_DIR / r["filename"]).resolve()
    if fp.is_file():
        return FileResponse(fp, media_type="image/webp")
    raise HTTPException(404, "图片文件不存在")


@app.post("/api/gallery/{gid}/favorite")
async def api_gallery_favorite(gid: str, payload: dict[str, Any] = Body(...)):
    fav = 1 if payload.get("favorite") else 0
    con = get_conn()
    try:
        con.execute("UPDATE gallery_items SET favorite=? WHERE id=?", (fav, gid))
        con.commit()
        r = con.execute("SELECT * FROM gallery_items WHERE id=?", (gid,)).fetchone()
        if not r:
            raise HTTPException(404, "图片不存在")
        return _serialize_gallery(r)
    finally:
        con.close()


@app.delete("/api/gallery/{gid}")
async def api_gallery_delete(gid: str, permanent: bool = False):
    con = get_conn()
    try:
        r = con.execute("SELECT * FROM gallery_items WHERE id=?", (gid,)).fetchone()
        if not r:
            raise HTTPException(404, "图片不存在")
        if permanent or r["deleted_at"] is not None:
            for p in (GALLERY_DIR / r["filename"], THUMBS_DIR / Path(r["thumb_filename"]).name):
                if p.is_file():
                    p.unlink(missing_ok=True)
            con.execute("DELETE FROM gallery_items WHERE id=?", (gid,))
        else:
            con.execute("UPDATE gallery_items SET deleted_at=? WHERE id=?", (now_iso(), gid))
        con.commit()
        return {"ok": True, "storage": get_storage_usage()}
    finally:
        con.close()


@app.post("/api/gallery/{gid}/restore")
async def api_gallery_restore(gid: str):
    con = get_conn()
    try:
        con.execute("UPDATE gallery_items SET deleted_at=NULL WHERE id=?", (gid,))
        con.commit()
        return {"ok": True}
    finally:
        con.close()


@app.post("/api/gallery/empty-trash")
async def api_gallery_empty_trash():
    con = get_conn()
    try:
        rows = con.execute("SELECT id, filename, thumb_filename FROM gallery_items WHERE deleted_at IS NOT NULL").fetchall()
        for r in rows:
            for p in (GALLERY_DIR / r["filename"], THUMBS_DIR / Path(r["thumb_filename"]).name):
                if p.is_file():
                    p.unlink(missing_ok=True)
        con.execute("DELETE FROM gallery_items WHERE deleted_at IS NOT NULL")
        con.commit()
        return {"ok": True, "removed": len(rows), "storage": get_storage_usage()}
    finally:
        con.close()


# ==============================================================================
# 静态前端 SPA 托管
# ==============================================================================
if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}")
async def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(404, "接口不存在")
    if FRONTEND_DIST.is_dir():
        cand = (FRONTEND_DIST / full_path).resolve()
        if full_path and cand.is_relative_to(FRONTEND_DIST) and cand.is_file():
            return FileResponse(cand)
        index_html = FRONTEND_DIST / "index.html"
        if index_html.is_file():
            return FileResponse(index_html)
    return JSONResponse({"ok": True, "message": "Yongle Studio backend running (frontend not built yet)"})
