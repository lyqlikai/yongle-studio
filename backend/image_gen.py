from __future__ import annotations

import asyncio
import base64
import io
import json
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from PIL import Image, ImageOps

from .config import GALLERY_DIR, THUMBS_DIR, ensure_dirs
from .db import get_conn, get_settings, new_id, now_iso

# 512MB 小内存防 OOM 关键保护：
# 1) 图片转码/缩略图串行执行
_ENCODE_SEM = asyncio.Semaphore(1)
# 2) 虾登通道并发上限 3（遵循接口文档防 429）
_XIADENG_SEM = asyncio.Semaphore(3)
# 3) Latent 单账号在途任务串行保护（防 409 too_many_active）
_LATENT_SEM = asyncio.Semaphore(1)
# 4) Magius 单账号并发上限 4（遵循官方文档防 429 CONCURRENCY_LIMIT）
_MAGIUS_SEM = asyncio.Semaphore(4)

# MengMa 严格锁定 1K 档位（防止误传 2K/4K 尺寸导致多倍扣费）
_MENGMA_1K_SIZES = {
    "768x1024",
    "864x1152",
    "648x1152",
    "1024x1024",
    "1152x864",
    "1152x648",
}

# 渠道额度查询轻量内存缓存（TTL 45s，避免频繁打上游）
_QUOTA_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_QUOTA_TTL_S = 45.0


def _convert_to_webp_and_thumb(raw_bytes: bytes, quality: int = 90) -> dict[str, Any]:
    ensure_dirs()
    with Image.open(io.BytesIO(raw_bytes)) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGB")
        width, height = im.size

        ym = datetime.now(timezone.utc).strftime("%Y%m")
        sub_dir = GALLERY_DIR / ym
        sub_dir.mkdir(parents=True, exist_ok=True)
        uid = new_id("img")
        rel_file = f"{ym}/{uid}.webp"
        out_path = GALLERY_DIR / rel_file

        im.save(out_path, format="WEBP", quality=max(60, min(98, quality)), method=4)
        file_bytes = out_path.stat().st_size

        # 400px 轻量缩略图用于画廊流畅滚动
        thumb_name = f"{uid}_400.webp"
        thumb_path = THUMBS_DIR / thumb_name
        thumb_im = im.copy()
        thumb_im.thumbnail((420, 420), Image.Resampling.LANCZOS)
        thumb_im.save(thumb_path, format="WEBP", quality=78, method=4)

        return {
            "filename": rel_file,
            "thumb_filename": thumb_name,
            "width": width,
            "height": height,
            "bytes": file_bytes,
        }


def prepare_reference_image(raw_bytes: bytes, max_edge: int = 2048) -> tuple[str, str, int, int]:
    """将参考图安全缩放至长边 <= max_edge，返回 (mime, base64_str, w, h)。"""
    with Image.open(io.BytesIO(raw_bytes)) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode in ("RGBA", "LA", "P"):
            bg = Image.new("RGB", im.size, (255, 255, 255))
            im_rgba = im.convert("RGBA")
            bg.paste(im_rgba, mask=im_rgba.split()[-1])
            im = bg
        elif im.mode != "RGB":
            im = im.convert("RGB")
        if max(im.size) > max_edge:
            im.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        w, h = im.size
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=88, optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return "image/jpeg", b64, w, h


def get_storage_usage() -> dict[str, Any]:
    ensure_dirs()
    total_bytes = 0
    file_count = 0
    for p in GALLERY_DIR.rglob("*.webp"):
        if p.is_file():
            total_bytes += p.stat().st_size
            if p.parent != THUMBS_DIR:
                file_count += 1
    settings = get_settings()
    quota_mb = max(200, int(settings.get("gallery_quota_mb") or 3500))
    used_mb = round(total_bytes / (1024 * 1024), 2)
    return {
        "used_bytes": total_bytes,
        "used_mb": used_mb,
        "quota_mb": quota_mb,
        "percent": round(min(100.0, (used_mb / quota_mb) * 100.0), 1),
        "file_count": file_count,
    }


async def _download_image_bytes(client: httpx.AsyncClient, url: str) -> bytes:
    resp = await client.get(url, timeout=120.0, follow_redirects=True)
    resp.raise_for_status()
    return resp.content


async def _extract_images_from_openai_data(client: httpx.AsyncClient, data_list: list[dict[str, Any]]) -> list[bytes]:
    out: list[bytes] = []
    for item in data_list:
        if item.get("b64_json"):
            out.append(base64.b64decode(item["b64_json"]))
        elif item.get("url"):
            out.append(await _download_image_bytes(client, item["url"]))
    return out


async def _poll_pipi_task(client: httpx.AsyncClient, base: str, headers: dict[str, str], task_id: Any) -> list[bytes]:
    poll_url = f"{base.rstrip('/')}/api/v1/tasks/{task_id}"
    for _ in range(45):
        await asyncio.sleep(4)
        r = await client.get(poll_url, headers=headers, timeout=30.0)
        if r.status_code >= 500:
            continue
        if r.status_code >= 400:
            raise RuntimeError(f"皮皮任务查询失败 HTTP {r.status_code}: {r.text[:240]}")
        j = r.json()
        data_list = j.get("data") or (j.get("result") or {}).get("data") or []
        if data_list:
            return await _extract_images_from_openai_data(client, data_list)
        status = str(j.get("status") or "").lower()
        if status in ("failed", "error", "cancelled"):
            raise RuntimeError(f"皮皮任务失败: {j.get('error') or j.get('message') or status}")
    raise RuntimeError(f"皮皮任务 {task_id} 轮询超时，请稍后在控制台核对")


async def _call_pipi(
    channel: dict[str, Any],
    model: str,
    prompt: str,
    params: dict[str, Any],
    ref_images: list[tuple[str, str]],
) -> list[bytes]:
    """完整实现《皮皮智绘-生图API说明.md》全模型、全参数、图改图与 502/504 task_id 恢复。"""
    cfg = json.loads(channel.get("config_json") or "{}")
    base = channel["base_url"].rstrip("/")  # https://api.pipiwangcom.com/v1
    root_base = cfg.get("task_poll_base") or base.removesuffix("/v1")
    headers = {
        "Authorization": f"Bearer {channel['api_key']}",
        "Content-Type": "application/json",
        "User-Agent": "YongleStudio/1.0",
    }
    n = max(1, min(4, int(params.get("n") or 1)))
    size = (params.get("size") or "1024x1536").strip()
    resolution = (params.get("resolution") or "1k").strip().lower()
    nsfw = bool(params.get("nsfw"))
    resp_fmt = (params.get("response_format") or cfg.get("response_format") or "url").strip()

    m_low = model.lower()
    # 严格按官方手册防呆约束
    if m_low in ("grok-image-nsfw", "grok-imagine-nsfw"):
        if ref_images:
            raise ValueError("grok-image-nsfw 仅支持 1K 纯文生图，不支持传入参考图")
        resolution = "1k"
        nsfw = False  # 模型名已隐含 NSFW，按手册无需再传 nsfw
    elif m_low in ("gpt-image", "gpt-image-1", "image-1", "gpt"):
        if nsfw:
            raise ValueError("gpt-image 不支持 NSFW，请切换 grok-image-nsfw")
        if len(ref_images) > 4:
            raise ValueError("gpt-image 最多支持 4 张参考图")
    elif m_low in ("grok-image-2k", "grok-imagine-2k", "image-2-2k"):
        if nsfw:
            raise ValueError("grok-image-2k 不支持 NSFW")
        if len(ref_images) > 3:
            raise ValueError("grok-image-2k 最多支持 3 张参考图")
        resolution = "2k"
    else:
        # grok-image / image-2
        if nsfw:
            if ref_images:
                raise ValueError("Grok NSFW 模式禁止传入参考图")
            if resolution == "2k":
                raise ValueError("Grok NSFW 模式仅支持 1K 清晰度")
        max_refs = 3 if resolution == "2k" else 4
        if len(ref_images) > max_refs:
            raise ValueError(f"当前清晰度({resolution})最多支持 {max_refs} 张参考图")

    payload: dict[str, Any] = {
        "model": model,
        "prompt": prompt[:4000],
        "n": n,
        "size": size,
        "response_format": resp_fmt,
    }
    if m_low.startswith("grok") or m_low == "image-2":
        if m_low not in ("grok-image-nsfw", "grok-imagine-nsfw"):
            payload["resolution"] = resolution
            if nsfw:
                payload["nsfw"] = True

    if ref_images:
        endpoint = f"{base}/images/edits"
        uris = [f"data:{mime};base64,{b64}" for mime, b64 in ref_images]
        if len(uris) == 1:
            payload["image"] = {"url": uris[0]}
        else:
            payload["images"] = [{"url": u} for u in uris]
    else:
        endpoint = f"{base}/images/generations"

    proxy = (channel.get("proxy_url") or "").strip() or None
    async with httpx.AsyncClient(timeout=300.0, proxy=proxy, follow_redirects=True) as client:
        resp = await client.post(endpoint, headers=headers, json=payload)
        if resp.status_code in (502, 504):
            try:
                err_j = resp.json()
            except Exception:
                err_j = {}
            task_id = err_j.get("task_id")
            if task_id:
                return await _poll_pipi_task(client, root_base, headers, task_id)
            raise RuntimeError(f"皮皮上游超时 HTTP {resp.status_code}: {resp.text[:260]}")
        if resp.status_code >= 400:
            raise RuntimeError(f"皮皮生图失败 HTTP {resp.status_code}: {resp.text[:300]}")
        j = resp.json()
        data_list = j.get("data") or []
        if not data_list and j.get("task_id"):
            return await _poll_pipi_task(client, root_base, headers, j["task_id"])
        imgs = await _extract_images_from_openai_data(client, data_list)
        if not imgs:
            raise RuntimeError("皮皮未返回任何图片数据")
        return imgs


async def _call_xiadeng(
    channel: dict[str, Any],
    model: str,
    prompt: str,
    params: dict[str, Any],
) -> list[bytes]:
    cfg = json.loads(channel.get("config_json") or "{}")
    base = channel["base_url"].rstrip("/")
    endpoint = f"{base}/images/generations"
    headers = {
        "Authorization": f"Bearer {channel['api_key']}",
        "Content-Type": "application/json",
        "User-Agent": "YongleStudio/1.0",
    }
    n = max(1, min(int(cfg.get("max_n") or 2), int(params.get("n") or 1)))
    size = (params.get("size") or "2160*3840").strip()
    filter_small = params.get("filter_small")
    if filter_small is None:
        filter_small = bool(cfg.get("filter_small_default", True))
    min_width = int(params.get("min_width") or cfg.get("min_width") or 1500)
    max_retries = int(cfg.get("max_retries") or 3)

    results: list[bytes] = []
    proxy = (channel.get("proxy_url") or "").strip() or None
    async with _XIADENG_SEM:
        async with httpx.AsyncClient(timeout=240.0, proxy=proxy, follow_redirects=True) as client:
            for _ in range(n):
                chosen: bytes | None = None
                for attempt in range(max_retries):
                    payload = {
                        "model": model,
                        "prompt": prompt,
                        "n": 1,
                        "size": size,
                        "response_format": "b64_json",
                    }
                    resp = await client.post(endpoint, headers=headers, json=payload)
                    if resp.status_code >= 400:
                        raise RuntimeError(f"虾登生图失败 HTTP {resp.status_code}: {resp.text[:300]}")
                    imgs = await _extract_images_from_openai_data(client, resp.json().get("data") or [])
                    if not imgs:
                        continue
                    cand = imgs[0]
                    chosen = cand
                    if filter_small:
                        with Image.open(io.BytesIO(cand)) as im:
                            w, _ = im.size
                        if w >= min_width or attempt == max_retries - 1:
                            break
                    else:
                        break
                if chosen:
                    results.append(chosen)
    if not results:
        raise RuntimeError("虾登未返回有效图片")
    return results


async def _call_openai_compat(
    channel: dict[str, Any],
    model: str,
    prompt: str,
    params: dict[str, Any],
) -> list[bytes]:
    cfg = json.loads(channel.get("config_json") or "{}")
    base = channel["base_url"].rstrip("/")
    endpoint = f"{base}/images/generations"
    headers = {
        "Authorization": f"Bearer {channel['api_key']}",
        "Content-Type": "application/json",
        "User-Agent": "YongleStudio/1.0",
    }
    n = max(1, min(int(cfg.get("max_n") or 4), int(params.get("n") or 1)))
    size = (params.get("size") or "1024x1536").strip()
    payload: dict[str, Any] = {"model": model, "prompt": prompt, "n": n, "size": size}
    if cfg.get("response_format"):
        payload["response_format"] = cfg["response_format"]

    proxy = (channel.get("proxy_url") or "").strip() or None
    async with httpx.AsyncClient(timeout=240.0, proxy=proxy, follow_redirects=True) as client:
        resp = await client.post(endpoint, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"生图失败 HTTP {resp.status_code}: {resp.text[:300]}")
        imgs = await _extract_images_from_openai_data(client, resp.json().get("data") or [])
    if not imgs:
        raise RuntimeError("接口未返回任何图片")
    return imgs


def _clamp_mengma_1k_size(size: str) -> str:
    """将 MengMa 生图尺寸严格锁定在 1K 档位（类似 768x1024 竖图），防止误触 2K/4K。"""
    s = (size or "").strip().lower().replace("*", "x")
    if s in _MENGMA_1K_SIZES:
        return s
    ratio_map = {
        "3:4": "768x1024",
        "2:3": "768x1024",
        "9:16": "648x1152",
        "1:1": "1024x1024",
        "4:3": "1152x864",
        "3:2": "1152x864",
        "16:9": "1152x648",
    }
    if s in ratio_map:
        return ratio_map[s]
    if "x" in s:
        try:
            w_str, h_str = s.split("x", 1)
            w, h = int(w_str), int(h_str)
            if w > 0 and h > 0:
                r = w / h
                if abs(r - 1.0) <= 0.12:
                    return "1024x1024"
                if r < 0.65:
                    return "648x1152"
                if r < 1.0:
                    return "768x1024"
                if r > 1.55:
                    return "1152x648"
                return "1152x864"
        except ValueError:
            pass
    return "768x1024"


async def _call_mengma(
    channel: dict[str, Any],
    model: str,
    prompt: str,
    params: dict[str, Any],
    ref_images: list[tuple[str, str]],
) -> list[bytes]:
    """MengMa 猛犸生图适配器：强制锁定 1K 画质（默认 768x1024 竖图），支持文生图与参考图编辑。"""
    cfg = json.loads(channel.get("config_json") or "{}")
    base = channel["base_url"].rstrip("/")
    n = max(1, min(int(cfg.get("max_n") or 4), int(params.get("n") or 1)))
    locked_size = _clamp_mengma_1k_size(params.get("size") or cfg.get("default_size") or "768x1024")
    proxy = (channel.get("proxy_url") or "").strip() or None

    async with httpx.AsyncClient(timeout=240.0, proxy=proxy, follow_redirects=True) as client:
        if ref_images:
            endpoint = f"{base}/images/edits"
            headers = {
                "Authorization": f"Bearer {channel['api_key']}",
                "User-Agent": "YongleStudio/1.0",
            }
            files_part = [
                ("image", (f"ref_{idx}.jpg", base64.b64decode(b64), mime))
                for idx, (mime, b64) in enumerate(ref_images[:4])
            ]
            data_part = {
                "model": model,
                "prompt": prompt,
                "size": locked_size,
                "n": str(n),
            }
            resp = await client.post(endpoint, headers=headers, data=data_part, files=files_part)
        else:
            endpoint = f"{base}/images/generations"
            headers = {
                "Authorization": f"Bearer {channel['api_key']}",
                "Content-Type": "application/json",
                "User-Agent": "YongleStudio/1.0",
            }
            payload: dict[str, Any] = {
                "model": model,
                "prompt": prompt,
                "size": locked_size,
                "n": n,
            }
            if cfg.get("response_format"):
                payload["response_format"] = cfg["response_format"]
            resp = await client.post(endpoint, headers=headers, json=payload)

        if resp.status_code >= 400:
            raise RuntimeError(f"MengMa 生图失败 HTTP {resp.status_code}: {resp.text[:300]}")
        imgs = await _extract_images_from_openai_data(client, resp.json().get("data") or [])
    if not imgs:
        raise RuntimeError("MengMa 未返回任何图片")
    return imgs


def _translate_magius_error(status_code: int, text: str) -> str:
    if status_code == 401:
        return "Magius API Key 无效或已禁用（401）"
    if status_code == 402:
        return "Magius 积分不足（402），请前往官方站签到补充积分"
    if status_code == 429:
        return "Magius 已达单账号并发上限（4 个任务，429），请稍后重试"
    return f"Magius 生图失败 HTTP {status_code}: {text[:280]}"


async def _call_magius(
    channel: dict[str, Any],
    model: str,
    prompt: str,
    params: dict[str, Any],
    ref_images: list[tuple[str, str]],
    job_id: str | None = None,
) -> list[bytes]:
    """
    Magius GPT-Image-2.6 适配器（遵循 https://img.magius-wing.me/api-docs.md）：
    - 纯文生图走官方推荐防超时异步接口 POST /v1/images/tasks + GET /v1/images/tasks/{id}
    - 带 1–4 张参考图走 POST /v1/images/edits multipart 改图
    - 单次任务固定 n=1（多张时按序提交，并发受 _MAGIUS_SEM <= 4 保护）
    """
    cfg = json.loads(channel.get("config_json") or "{}")
    base = channel["base_url"].rstrip("/")  # https://img.magius-wing.me/v1
    n = max(1, min(int(cfg.get("max_n") or 2), int(params.get("n") or 1)))
    size = (params.get("size") or "1024x1536").strip()
    proxy = (channel.get("proxy_url") or "").strip() or None
    auth_headers = {
        "Authorization": f"Bearer {channel['api_key']}",
        "User-Agent": "YongleStudio/1.0",
    }
    json_headers = {**auth_headers, "Content-Type": "application/json"}

    results: list[bytes] = []
    async with _MAGIUS_SEM:
        async with httpx.AsyncClient(timeout=180.0, proxy=proxy, follow_redirects=True) as client:
            for idx in range(n):
                if ref_images:
                    if n > 1:
                        _update_job_stage(job_id, f"Magius 改图请求中 ({idx + 1}/{n})...")
                    files_part = [
                        ("image", (f"ref_{i}.jpg", base64.b64decode(b64), mime))
                        for i, (mime, b64) in enumerate(ref_images[:4])
                    ]
                    data_part = {
                        "model": model,
                        "prompt": prompt,
                        "size": size,
                        "response_format": "url",
                    }
                    resp = await client.post(
                        f"{base}/images/edits",
                        headers=auth_headers,
                        data=data_part,
                        files=files_part,
                        timeout=120.0,
                    )
                    if resp.status_code >= 400:
                        raise RuntimeError(_translate_magius_error(resp.status_code, resp.text))
                    imgs = await _extract_images_from_openai_data(client, resp.json().get("data") or [])
                    if not imgs:
                        raise RuntimeError("Magius 改图未返回图片")
                    results.append(imgs[0])
                else:
                    if n > 1:
                        _update_job_stage(job_id, f"Magius 提交异步任务 ({idx + 1}/{n})...")
                    else:
                        _update_job_stage(job_id, "Magius 提交异步任务中...")
                    sub = await client.post(
                        f"{base}/images/tasks",
                        headers=json_headers,
                        json={"model": model, "prompt": prompt, "size": size},
                        timeout=30.0,
                    )
                    if sub.status_code >= 400:
                        raise RuntimeError(_translate_magius_error(sub.status_code, sub.text))
                    sub_j = sub.json()
                    task_id = sub_j.get("id")
                    if not task_id:
                        raise RuntimeError(f"Magius 未返回任务 ID: {sub.text[:220]}")

                    final_data: dict[str, Any] | None = None
                    for _ in range(100):  # 最长 ~300 秒
                        await asyncio.sleep(3)
                        poll = await client.get(f"{base}/images/tasks/{task_id}", headers=auth_headers, timeout=25.0)
                        if poll.status_code >= 500:
                            continue
                        if poll.status_code >= 400:
                            raise RuntimeError(_translate_magius_error(poll.status_code, poll.text))
                        pj = poll.json()
                        st_str = str(pj.get("status") or "").lower()
                        elapsed = pj.get("elapsed")
                        if st_str in ("queued", "pending", "running", "processing"):
                            suffix = f" ({elapsed}s)" if elapsed is not None else "..."
                            prefix = f" ({idx + 1}/{n})" if n > 1 else ""
                            _update_job_stage(job_id, f"Magius 渲染中{prefix}{suffix}")
                        elif st_str == "succeeded":
                            final_data = pj
                            break
                        elif st_str in ("failed", "error", "cancelled"):
                            raise RuntimeError(f"Magius 渲染失败（积分已自动退还）: {pj.get('error') or st_str}")

                    if not final_data:
                        raise RuntimeError(f"Magius 任务 {task_id} 轮询超时")

                    if final_data.get("b64_json"):
                        results.append(base64.b64decode(final_data["b64_json"]))
                    elif final_data.get("url"):
                        results.append(await _download_image_bytes(client, final_data["url"]))
                    elif final_data.get("data"):
                        imgs = await _extract_images_from_openai_data(client, final_data["data"])
                        if imgs:
                            results.append(imgs[0])
                    else:
                        raise RuntimeError("Magius 任务成功但未返回图片链接或数据")

    if not results:
        raise RuntimeError("Magius 未返回有效图片")
    return results


def _is_cf_challenge(status_code: int, text: str) -> bool:
    if status_code != 403:
        return False
    low = (text or "").lower()
    return "just a moment" in low or "cf-mitigated" in low or "challenge-platform" in low


def _map_latent_resolution(size: str, resolution: str) -> str:
    r = (resolution or "").strip().lower()
    if r in ("portrait", "square", "landscape"):
        return r
    s = (size or "").strip().lower().replace("*", "x")
    if s in ("1024x1024", "1:1", "square"):
        return "square"
    if s in ("1536x928", "16:9", "4:3", "landscape"):
        return "landscape"
    return "portrait"


def _update_job_stage(job_id: str | None, stage: str) -> None:
    if not job_id:
        return
    con = get_conn()
    try:
        con.execute("UPDATE jobs SET stage=?, updated_at=? WHERE id=?", (stage, now_iso(), job_id))
        con.commit()
    finally:
        con.close()


async def _call_latent_moss(
    channel: dict[str, Any],
    prompt: str,
    params: dict[str, Any],
    job_id: str | None = None,
) -> tuple[list[bytes], dict[str, Any]]:
    """完整实现 Latent MOSS-Image 异步生图协议（https://latent.moe/docs/api）。"""
    cfg = json.loads(channel.get("config_json") or "{}")
    base = (channel.get("base_url") or "https://latent.moe").rstrip("/")
    headers = {
        "Authorization": f"Bearer {channel['api_key']}",
        "Content-Type": "application/json",
        "User-Agent": "YongleStudio/1.0",
    }
    n = max(1, min(int(cfg.get("max_n") or 2), int(params.get("n") or 1)))
    resolution = _map_latent_resolution(params.get("size") or "", params.get("resolution") or "")
    steps = max(4, min(8, int(params.get("steps") or cfg.get("default_steps") or 4)))
    raw_seed = params.get("seed")
    seed_val: int | None = None
    if raw_seed is not None and str(raw_seed).strip() != "":
        seed_val = max(0, min(9007199254740991, int(raw_seed)))

    proxy = (channel.get("proxy_url") or "").strip() or None
    results: list[bytes] = []
    extra_meta: dict[str, Any] = {
        "resolution": resolution,
        "steps": steps,
        "sampler": "euler",
        "scheduler": "moss",
    }

    async with _LATENT_SEM:
        async with httpx.AsyncClient(timeout=120.0, proxy=proxy, follow_redirects=True) as client:
            # 1) 先查 worker 在线状态，防止无 worker 时死等
            stt = await client.get(f"{base}/api/generate/status", headers=headers, timeout=20.0)
            if _is_cf_challenge(stt.status_code, stt.text):
                raise RuntimeError("当前服务器 IP 被 latent.moe 的 Cloudflare 质询拦截（403），请在设置页为 Latent MOSS 配置代理（proxy_url）后重试")
            if stt.status_code == 401:
                raise RuntimeError("Latent API Key 无效或已撤销（401）")
            if stt.status_code >= 400:
                raise RuntimeError(f"Latent 状态检查失败 HTTP {stt.status_code}: {stt.text[:240]}")
            stt_j = stt.json()
            if int(stt_j.get("workersOnline") or 0) <= 0:
                raise RuntimeError("Latent 当前没有在线的 MOSS GPU Worker（workersOnline=0），请稍后再试")

            for idx in range(n):
                if n > 1:
                    _update_job_stage(job_id, f"MOSS 队列提交中 ({idx + 1}/{n})...")
                payload: dict[str, Any] = {
                    "prompt": prompt[:2000],
                    "resolution": resolution,
                    "steps": steps,
                    "sampler": "euler",
                    "scheduler": "moss",
                }
                if seed_val is not None:
                    payload["seed"] = seed_val if idx == 0 else (seed_val + idx) % 9007199254740991

                submit_headers = dict(headers)
                submit_headers["Idempotency-Key"] = str(uuid.uuid4())
                sub = await client.post(f"{base}/api/generate", headers=submit_headers, json=payload, timeout=30.0)
                if _is_cf_challenge(sub.status_code, sub.text):
                    raise RuntimeError("当前服务器 IP 被 latent.moe 的 Cloudflare 拦截（403），请配置 proxy_url 后重试")
                if sub.status_code == 401:
                    raise RuntimeError("Latent API Key 无效或已撤销（401）")
                if sub.status_code == 409:
                    raise RuntimeError("Latent 当前账号已有在途渲染任务（409 too_many_active），请稍候再试")
                if sub.status_code == 429:
                    raise RuntimeError("Latent 本周生图额度已用尽（429 quota_exhausted）")
                if sub.status_code == 503:
                    raise RuntimeError("Latent 渲染队列已满（503 queue_full），请稍后重试")
                if sub.status_code >= 400:
                    raise RuntimeError(f"Latent 提交失败 HTTP {sub.status_code}: {sub.text[:280]}")

                sub_j = sub.json()
                remote_id = sub_j.get("id")
                if not remote_id:
                    raise RuntimeError(f"Latent 未返回任务 ID: {sub.text[:200]}")

                # 2) 每 2 秒轮询直到结束
                final_job: dict[str, Any] | None = None
                for _ in range(90):
                    await asyncio.sleep(2)
                    poll = await client.get(f"{base}/api/generate/{remote_id}", headers=headers, timeout=25.0)
                    if poll.status_code >= 500:
                        continue
                    if poll.status_code >= 400:
                        raise RuntimeError(f"Latent 轮询失败 HTTP {poll.status_code}: {poll.text[:240]}")
                    pj = poll.json()
                    st_str = str(pj.get("status") or "").lower()
                    if st_str == "queued":
                        qpos = pj.get("queuePosition")
                        _update_job_stage(job_id, f"MOSS 排队中" + (f"（前方 {qpos} 位）" if qpos is not None else "..."))
                    elif st_str in ("leased", "running"):
                        prog = pj.get("progress")
                        _update_job_stage(job_id, f"MOSS 渲染中" + (f" {prog}%" if prog is not None else "..."))
                    elif st_str == "succeeded":
                        final_job = pj
                        break
                    elif st_str in ("failed", "cancelled"):
                        code = pj.get("errorCode") or st_str
                        raise RuntimeError(f"Latent MOSS 渲染失败: {code}")

                if not final_job:
                    raise RuntimeError(f"Latent MOSS 任务 {remote_id} 轮询超时")

                artwork_id = final_job.get("artworkId")
                if not artwork_id:
                    raise RuntimeError("Latent MOSS 渲染成功但未返回 artworkId")
                if final_job.get("seed") is not None:
                    extra_meta["seed"] = final_job["seed"]
                extra_meta["artwork_id"] = artwork_id

                # 3) 拉取私有成品原图（优先 original，回退 preview）
                media_headers = {"Authorization": f"Bearer {channel['api_key']}", "User-Agent": "YongleStudio/1.0"}
                img_resp = await client.get(f"{base}/api/media/{artwork_id}?size=original", headers=media_headers, timeout=90.0)
                if img_resp.status_code != 200:
                    img_resp = await client.get(f"{base}/api/media/{artwork_id}?size=preview", headers=media_headers, timeout=90.0)
                if img_resp.status_code != 200:
                    raise RuntimeError(f"Latent 下载成图失败 HTTP {img_resp.status_code}")
                results.append(img_resp.content)

    if not results:
        raise RuntimeError("Latent MOSS 未返回有效图片")
    return results, extra_meta


async def run_generation_job(job_id: str, ref_images: list[tuple[str, str]]) -> None:
    """后台异步执行生图任务、自动转 WebP 90% 落盘并写入画廊。"""
    t0 = time.monotonic()
    con = get_conn()
    try:
        job = con.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        if not job:
            return
        channel = con.execute("SELECT * FROM image_channels WHERE id=?", (job["channel_id"],)).fetchone()
        if not channel:
            raise RuntimeError("生图渠道不存在")
        channel_d = dict(channel)
        params = json.loads(job["params_json"] or "{}")
        con.execute("UPDATE jobs SET status='running', stage='正在调用生图接口...', updated_at=? WHERE id=?", (now_iso(), job_id))
        con.commit()
    finally:
        con.close()

    try:
        adapter = channel_d["adapter"]
        prompt = job["prompt"]
        model = job["model"]
        if adapter == "pipi":
            raw_list = await _call_pipi(channel_d, model, prompt, params, ref_images)
        elif adapter == "xiadeng":
            raw_list = await _call_xiadeng(channel_d, model, prompt, params)
        elif adapter == "magius":
            raw_list = await _call_magius(channel_d, model, prompt, params, ref_images, job_id=job_id)
        elif adapter == "mengma":
            raw_list = await _call_mengma(channel_d, model, prompt, params, ref_images)
        elif adapter == "latent_moss":
            raw_list, moss_meta = await _call_latent_moss(channel_d, prompt, params, job_id=job_id)
            params.update(moss_meta)
        else:
            raw_list = await _call_openai_compat(channel_d, model, prompt, params)
        # 生图消耗额度后失效该渠道缓存，便于前端刷新最新余额
        _QUOTA_CACHE.pop(channel_d["id"], None)

        # 串行 WebP 落盘保护 512MB RAM
        settings = get_settings()
        quality = int(settings.get("webp_quality") or 90)
        saved_ids: list[str] = []
        duration_ms = int((time.monotonic() - t0) * 1000)

        con = get_conn()
        try:
            con.execute("UPDATE jobs SET stage='正在转换高画质 WebP 入画廊...', updated_at=? WHERE id=?", (now_iso(), job_id))
            con.commit()
            for raw_bytes in raw_list:
                async with _ENCODE_SEM:
                    info = await asyncio.to_thread(_convert_to_webp_and_thumb, raw_bytes, quality)
                gid = new_id("gal")
                con.execute(
                    """
                    INSERT INTO gallery_items(
                        id, filename, thumb_filename, prompt, negative_prompt,
                        channel_id, channel_name, model, size, resolution, nsfw,
                        width, height, bytes, duration_ms, favorite, params_json, deleted_at, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?)
                    """,
                    (
                        gid,
                        info["filename"],
                        info["thumb_filename"],
                        prompt,
                        params.get("negative_prompt") or "",
                        channel_d["id"],
                        channel_d["name"],
                        model,
                        params.get("size") or "",
                        params.get("resolution") or "",
                        1 if (params.get("nsfw") or "nsfw" in model.lower()) else 0,
                        info["width"],
                        info["height"],
                        info["bytes"],
                        duration_ms,
                        json.dumps(params, ensure_ascii=False),
                        now_iso(),
                    ),
                )
                saved_ids.append(gid)
            con.execute(
                """
                UPDATE jobs SET status='succeeded', stage='已完成', result_ids_json=?, duration_ms=?, updated_at=?
                WHERE id=?
                """,
                (json.dumps(saved_ids), duration_ms, now_iso(), job_id),
            )
            con.commit()
        finally:
            con.close()
    except Exception as exc:
        duration_ms = int((time.monotonic() - t0) * 1000)
        con = get_conn()
        try:
            con.execute(
                "UPDATE jobs SET status='failed', stage='生成失败', error=?, duration_ms=?, updated_at=? WHERE id=?",
                (str(exc)[:500], duration_ms, now_iso(), job_id),
            )
            con.commit()
        finally:
            con.close()


async def test_image_channel(channel: dict[str, Any]) -> dict[str, Any]:
    """零消耗探活：OpenAI系走 GET /models，Latent MOSS 走 GET /api/generate/status。"""
    base = (channel.get("base_url") or "").rstrip("/")
    adapter = channel.get("adapter") or "openai_compat"
    headers = {"Authorization": f"Bearer {channel.get('api_key', '')}", "User-Agent": "YongleStudio/1.0"}
    proxy = (channel.get("proxy_url") or "").strip() or None
    t0 = time.monotonic()
    try:
        if adapter == "latent_moss":
            url = f"{base}/api/generate/status"
            async with httpx.AsyncClient(timeout=15.0, proxy=proxy, follow_redirects=True) as client:
                r = await client.get(url, headers=headers)
            ms = int((time.monotonic() - t0) * 1000)
            if r.status_code == 200:
                j = r.json()
                workers = j.get("workersOnline", 0)
                queued = j.get("queued", 0)
                return {
                    "ok": True,
                    "status": 200,
                    "latency_ms": ms,
                    "models": ["moss-image"],
                    "workers_online": workers,
                    "queued": queued,
                    "detail": f"MOSS 在线 Worker {workers} / 排队 {queued}",
                }
            if _is_cf_challenge(r.status_code, r.text):
                return {
                    "ok": False,
                    "status": 403,
                    "latency_ms": ms,
                    "error": "被 Cloudflare 403 质询拦截（当前机房 IP 受限），请在下方填写 proxy_url 后重试",
                }
            return {"ok": False, "status": r.status_code, "latency_ms": ms, "error": r.text[:240]}

        url = f"{base}/models"
        async with httpx.AsyncClient(timeout=15.0, proxy=proxy, follow_redirects=True) as client:
            r = await client.get(url, headers=headers)
            ms = int((time.monotonic() - t0) * 1000)
            if r.status_code == 200:
                data = r.json().get("data") or []
                ids = [x.get("id") for x in data if isinstance(x, dict) and x.get("id")]
                res: dict[str, Any] = {"ok": True, "status": 200, "latency_ms": ms, "models": ids[:12]}
                if adapter == "magius":
                    try:
                        qr = await client.get(f"{base}/quota", headers=headers, timeout=10.0)
                        if qr.status_code == 200:
                            qj = qr.json()
                            res["detail"] = f"剩余 {qj.get('quota', '?')} 积分 · 并发 {qj.get('active_tasks', 0)}/{qj.get('max_concurrency', 4)}"
                    except Exception:
                        pass
                elif adapter == "mengma":
                    res["detail"] = f"{len(ids)} 个模型可用 · 已锁定 1K 画质"
                return res
            return {"ok": False, "status": r.status_code, "latency_ms": ms, "error": r.text[:240]}
    except Exception as exc:
        msg = str(exc).strip() or type(exc).__name__
        return {"ok": False, "status": 0, "error": msg[:240]}


def _quota_result(
    cid: str,
    *,
    supported: bool,
    ok: bool,
    status: str,
    label: str,
    detail: str = "",
    balance: float | int | None = None,
    unit: str = "",
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "channel_id": cid,
        "supported": supported,
        "ok": ok,
        "status": status,
        "label": label,
        "detail": detail,
        "balance": balance,
        "unit": unit,
        "checked_at": now_iso(),
    }
    if extra:
        out["extra"] = extra
    return out


async def fetch_channel_quota(channel: dict[str, Any], force: bool = False) -> dict[str, Any]:
    """
    通过各生图渠道 API Key 实时查询余额/剩余额度（零消耗只读接口，带 45s TTL 缓存）。
    支持：
    - pipi: GET /api/v1/me -> pointsBalance
    - magius: GET /v1/quota -> quota, active_tasks, max_concurrency
    - xiadeng: 公益不限量标注
    - ChatGPT2API 系（如十七生图）: GET /auth/status -> quota.image_remaining
    - latent_moss: GET /api/generate/status -> workersOnline / queued
    - mengma / 其他未开放 Key 余额接口的站点: 明确标注状态
    """
    cid = channel["id"]
    now_mono = time.monotonic()
    if not force and cid in _QUOTA_CACHE:
        ts_cached, cached_val = _QUOTA_CACHE[cid]
        if (now_mono - ts_cached) < _QUOTA_TTL_S:
            return cached_val

    adapter = channel.get("adapter") or "openai_compat"
    base = (channel.get("base_url") or "").strip().rstrip("/")
    api_key = (channel.get("api_key") or "").strip()
    cfg = json.loads(channel.get("config_json") or "{}")
    proxy = (channel.get("proxy_url") or "").strip() or None
    headers = {"Authorization": f"Bearer {api_key}", "User-Agent": "YongleStudio/1.0"}

    if adapter == "xiadeng":
        res = _quota_result(
            cid,
            supported=True,
            ok=True,
            status="unlimited",
            label="公益不限量",
            detail="免费不限次 · 最高 4K · 并发 ≤ 3",
            balance=None,
            unit="无限",
        )
        _QUOTA_CACHE[cid] = (now_mono, res)
        return res

    if not api_key:
        res = _quota_result(
            cid,
            supported=False,
            ok=False,
            status="unauthorized",
            label="未配置 Key",
            detail="请先在设置页填写 API Key",
        )
        _QUOTA_CACHE[cid] = (now_mono, res)
        return res

    if adapter == "mengma":
        res = _quota_result(
            cid,
            supported=False,
            ok=True,
            status="unsupported",
            label="锁定 1K · 官网查额",
            detail="MengMa API Key 暂未开放余额查询接口，请登录官网查看余额（已锁定 1K 防误扣 2K）",
        )
        _QUOTA_CACHE[cid] = (now_mono, res)
        return res

    try:
        async with httpx.AsyncClient(timeout=10.0, proxy=proxy, follow_redirects=True) as client:
            if adapter == "pipi":
                root_base = (cfg.get("task_poll_base") or base.removesuffix("/v1")).rstrip("/")
                r = await client.get(f"{root_base}/api/v1/me", headers=headers)
                if r.status_code == 200:
                    j = r.json()
                    pts = j.get("pointsBalance")
                    total_gen = j.get("totalGenSuccess", 0)
                    checked = bool(j.get("checkedInToday"))
                    st = "exhausted" if (isinstance(pts, (int, float)) and pts <= 0) else ("low" if (isinstance(pts, (int, float)) and pts < 30) else "ok")
                    res = _quota_result(
                        cid,
                        supported=True,
                        ok=True,
                        status=st,
                        label=f"余额 {pts} 积分",
                        detail=f"累计成功 {total_gen} 张 · 今日{'已签到' if checked else '未签到'}",
                        balance=pts,
                        unit="积分",
                        extra={"checked_in_today": checked, "total_gen": total_gen},
                    )
                elif r.status_code in (401, 403):
                    res = _quota_result(cid, supported=True, ok=False, status="unauthorized", label="Key 无效 (401)", detail=r.text[:160])
                else:
                    res = _quota_result(cid, supported=True, ok=False, status="error", label=f"查询失败 ({r.status_code})", detail=r.text[:160])

            elif adapter == "magius":
                r = await client.get(f"{base}/quota", headers=headers)
                if r.status_code == 200:
                    j = r.json()
                    quota = j.get("quota")
                    active = j.get("active_tasks", 0)
                    max_c = j.get("max_concurrency", 4)
                    cost = j.get("cost_per_image", 1)
                    st = "exhausted" if (isinstance(quota, (int, float)) and quota <= 0) else ("low" if (isinstance(quota, (int, float)) and quota <= 10) else "ok")
                    res = _quota_result(
                        cid,
                        supported=True,
                        ok=True,
                        status=st,
                        label=f"剩余 {quota} 积分",
                        detail=f"并发 {active}/{max_c} · {cost} 积分/张",
                        balance=quota,
                        unit="积分",
                        extra={"active_tasks": active, "max_concurrency": max_c, "cost_per_image": cost},
                    )
                elif r.status_code in (401, 403):
                    res = _quota_result(cid, supported=True, ok=False, status="unauthorized", label="Key 无效 (401)", detail=r.text[:160])
                else:
                    res = _quota_result(cid, supported=True, ok=False, status="error", label=f"查询失败 ({r.status_code})", detail=r.text[:160])

            elif adapter == "latent_moss":
                r = await client.get(f"{base}/api/generate/status", headers=headers)
                if r.status_code == 200:
                    j = r.json()
                    workers = j.get("workersOnline", 0)
                    queued = j.get("queued", 0)
                    res = _quota_result(
                        cid,
                        supported=False,
                        ok=True,
                        status="ok" if workers > 0 else "low",
                        label=f"Worker {workers} · 排队 {queued}",
                        detail="Latent 未提供 Key 余额 API，当前展示在线 GPU Worker 状态",
                    )
                elif _is_cf_challenge(r.status_code, r.text):
                    res = _quota_result(
                        cid,
                        supported=False,
                        ok=False,
                        status="error",
                        label="直连遇 CF 403",
                        detail="当前机房 IP 被 Cloudflare 质询拦截，可在设置页配置 proxy_url",
                    )
                elif r.status_code == 401:
                    res = _quota_result(cid, supported=False, ok=False, status="unauthorized", label="Key 无效 (401)", detail="Latent API Key 无效或已撤销")
                else:
                    res = _quota_result(cid, supported=False, ok=False, status="error", label=f"状态异常 ({r.status_code})", detail=r.text[:160])

            else:
                # 通用 openai_compat：优先探测 ChatGPT2API 的 /auth/status（如十七生图），其次探 /quota
                root = base.removesuffix("/v1")
                res = None
                try:
                    sr = await client.get(f"{root}/auth/status", headers=headers)
                    if sr.status_code == 200 and "json" in (sr.headers.get("content-type") or ""):
                        sj = sr.json()
                        q = sj.get("quota") or {}
                        if "image_remaining" in q:
                            img_rem = q.get("image_remaining")
                            chat_rem = q.get("chat_remaining")
                            conc = q.get("concurrency_limit")
                            st = "exhausted" if (isinstance(img_rem, (int, float)) and img_rem <= 0) else ("low" if (isinstance(img_rem, (int, float)) and img_rem <= 5) else "ok")
                            res = _quota_result(
                                cid,
                                supported=True,
                                ok=True,
                                status=st,
                                label=f"剩余 {img_rem} 次生图",
                                detail=f"对话剩余 {chat_rem} 次 · 并发上限 {conc}",
                                balance=img_rem,
                                unit="次",
                                extra={"chat_remaining": chat_rem, "concurrency_limit": conc},
                            )
                    elif sr.status_code == 401:
                        # 再用 /models 确认是否 Key 失效（区分网站登录拦截 vs Key 无效）
                        mr = await client.get(f"{base}/models", headers=headers)
                        if mr.status_code == 401:
                            res = _quota_result(
                                cid,
                                supported=False,
                                ok=False,
                                status="unauthorized",
                                label="Key 已失效 (401)",
                                detail="该渠道 API Key 校验失败或已过期，请在设置页更换",
                            )
                except Exception:
                    pass

                if res is None:
                    # 尝试 /v1/quota
                    try:
                        qr = await client.get(f"{base}/quota", headers=headers)
                        if qr.status_code == 200 and "json" in (qr.headers.get("content-type") or ""):
                            qj = qr.json()
                            if "quota" in qj or "balance" in qj or "remaining" in qj:
                                val = qj.get("quota", qj.get("balance", qj.get("remaining")))
                                st = "exhausted" if (isinstance(val, (int, float)) and val <= 0) else "ok"
                                res = _quota_result(
                                    cid,
                                    supported=True,
                                    ok=True,
                                    status=st,
                                    label=f"余额 {val}",
                                    detail="通过 /v1/quota 实时查询",
                                    balance=val,
                                )
                    except Exception:
                        pass

                if res is None:
                    res = _quota_result(
                        cid,
                        supported=False,
                        ok=True,
                        status="unsupported",
                        label="暂不支持查余额",
                        detail="该中转未提供通过 API Key 查询额度的只读接口",
                    )
    except Exception as exc:
        msg = str(exc).strip() or type(exc).__name__
        res = _quota_result(cid, supported=False, ok=False, status="error", label="查询超时/异常", detail=msg[:180])

    _QUOTA_CACHE[cid] = (now_mono, res)
    return res


async def fetch_all_channel_quotas(channels: list[dict[str, Any]], force: bool = False) -> dict[str, dict[str, Any]]:
    if not channels:
        return {}
    results = await asyncio.gather(*(fetch_channel_quota(ch, force=force) for ch in channels), return_exceptions=True)
    out: dict[str, dict[str, Any]] = {}
    for ch, r in zip(channels, results):
        cid = ch["id"]
        if isinstance(r, Exception):
            out[cid] = _quota_result(cid, supported=False, ok=False, status="error", label="查询异常", detail=str(r)[:180])
        else:
            out[cid] = r
    return out
