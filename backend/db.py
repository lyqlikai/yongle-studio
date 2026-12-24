from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

from .config import (
    LLM_INIT_ENV,
    SOURCE_IMAGE_ENV,
    STUDIO_DB_PATH,
    ensure_dirs,
    parse_env_file,
)

DEFAULT_EXPERT_PROMPT = """你是「永乐画坊」的专属 AI 生图提示词专家。你的任务是和用户自然对话，将模糊的创意打磨成画面感极强、结构严谨、可直接投入图像生成模型的高质量 Prompt。

## 核心规则
1. **善用「永乐大典」语料**：当系统上下文附带了【永乐大典参考素材】时，优先有机吸收其中的场景、服饰、姿态、光影、机位与亮点词条，自然融合，不要生硬堆砌。
2. **严格遵守美感红线**：绝不出现以下词汇或概念——胶片、颗粒、噪点、毛孔、哑光、磨砂、复古、怀旧、做旧、低饱和、film grain、grain、matte skin、pores、peach fuzz、portra、vintage、retro。始终追求画面干净明亮通透、肤质细腻水润、层次柔和清晰。
3. **双语方言自适应**：
   - 默认输出**简体中文自然语言完整画面描述**（适合皮皮智绘 GPT/Grok、虾登、gpt-image-2.6 等现代大模型）。
   - 如果用户要求英文或二次元 Tag，则输出精炼英文描述或 Danbooru 逗号分隔标签。
4. **交付结构**：
   - 先用 1–2 句简短回应思路或说明采纳的大典元素；
   - 再把可直接用于生图的最终提示词放进单独的 ```prompt ... ``` 代码块中，确保代码块内只有纯净提示词正文（无多余前后缀、无字数说明），方便前端识别并一键送去生图！
   - 若用户明确要求「不提需求、随机灵感」，直接基于参考素材生成一段令人眼前一亮的完整提示词。"""

DEFAULT_SETTINGS = {
    "expert_system_prompt": DEFAULT_EXPERT_PROMPT,
    "webp_quality": "90",
    "gallery_quota_mb": "3500",
    "apply_beauty_clean": "1",
    "default_chat_llm_id": "",
    "default_vision_llm_id": "",
    "default_image_channel_id": "ch_xiadeng",
    "default_image_model": "xiadeng-image-1",
}

_lock = threading.RLock()


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def get_conn() -> sqlite3.Connection:
    ensure_dirs()
    con = sqlite3.connect(str(STUDIO_DB_PATH), check_same_thread=False, timeout=30.0)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL;")
    con.execute("PRAGMA foreign_keys=ON;")
    return con


def mask_key(key: str) -> str:
    s = (key or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return f"{s[:4]}••••{s[-4:]}"


def init_db() -> None:
    ensure_dirs()
    with _lock:
        con = get_conn()
        try:
            con.executescript(
                """
                CREATE TABLE IF NOT EXISTS app_settings (
                    k TEXT PRIMARY KEY,
                    v TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS llm_providers (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    protocol TEXT NOT NULL,           -- openai_chat | openai_responses | anthropic_messages | gemini_native
                    base_url TEXT NOT NULL,
                    api_key TEXT NOT NULL DEFAULT '',
                    models_json TEXT NOT NULL DEFAULT '[]',
                    default_model TEXT NOT NULL DEFAULT '',
                    supports_vision INTEGER NOT NULL DEFAULT 1,
                    extra_headers_json TEXT NOT NULL DEFAULT '{}',
                    system_prompt_override TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS image_channels (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    adapter TEXT NOT NULL,            -- pipi | xiadeng | magius | mengma | openai_compat | latent_moss
                    base_url TEXT NOT NULL,
                    api_key TEXT NOT NULL DEFAULT '',
                    models_json TEXT NOT NULL DEFAULT '[]',
                    default_model TEXT NOT NULL DEFAULT '',
                    config_json TEXT NOT NULL DEFAULT '{}',
                    proxy_url TEXT NOT NULL DEFAULT '',
                    note TEXT NOT NULL DEFAULT '',
                    expires_at TEXT NOT NULL DEFAULT '',
                    enabled INTEGER NOT NULL DEFAULT 1,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS conversations (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    llm_provider_id TEXT NOT NULL DEFAULT '',
                    llm_model TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS messages (
                    id TEXT PRIMARY KEY,
                    conversation_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    meta_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

                CREATE TABLE IF NOT EXISTS reverse_records (
                    id TEXT PRIMARY KEY,
                    mode TEXT NOT NULL,               -- full | style
                    target_format TEXT NOT NULL DEFAULT 'zh',
                    focus_note TEXT NOT NULL DEFAULT '',
                    llm_provider_id TEXT NOT NULL DEFAULT '',
                    llm_model TEXT NOT NULL DEFAULT '',
                    image_filename TEXT NOT NULL DEFAULT '',
                    image_w INTEGER NOT NULL DEFAULT 0,
                    image_h INTEGER NOT NULL DEFAULT 0,
                    anchors_json TEXT NOT NULL DEFAULT '[]',
                    palette_json TEXT NOT NULL DEFAULT '[]',
                    prompt TEXT NOT NULL DEFAULT '',
                    uncertain TEXT NOT NULL DEFAULT '',
                    raw_text TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_reverse_created ON reverse_records(created_at DESC);

                CREATE TABLE IF NOT EXISTS gallery_items (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    thumb_filename TEXT NOT NULL,
                    prompt TEXT NOT NULL DEFAULT '',
                    negative_prompt TEXT NOT NULL DEFAULT '',
                    channel_id TEXT NOT NULL DEFAULT '',
                    channel_name TEXT NOT NULL DEFAULT '',
                    model TEXT NOT NULL DEFAULT '',
                    size TEXT NOT NULL DEFAULT '',
                    resolution TEXT NOT NULL DEFAULT '',
                    nsfw INTEGER NOT NULL DEFAULT 0,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    bytes INTEGER NOT NULL DEFAULT 0,
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    favorite INTEGER NOT NULL DEFAULT 0,
                    params_json TEXT NOT NULL DEFAULT '{}',
                    deleted_at TEXT,
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_gallery_created ON gallery_items(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_gallery_deleted ON gallery_items(deleted_at);

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,             -- queued | running | succeeded | failed
                    stage TEXT NOT NULL DEFAULT '',
                    channel_id TEXT NOT NULL DEFAULT '',
                    channel_name TEXT NOT NULL DEFAULT '',
                    model TEXT NOT NULL DEFAULT '',
                    prompt TEXT NOT NULL DEFAULT '',
                    params_json TEXT NOT NULL DEFAULT '{}',
                    result_ids_json TEXT NOT NULL DEFAULT '[]',
                    error TEXT NOT NULL DEFAULT '',
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at DESC);
                """
            )
            for k, v in DEFAULT_SETTINGS.items():
                con.execute("INSERT OR IGNORE INTO app_settings(k, v) VALUES(?, ?)", (k, v))
            _seed_initial_providers(con)
            _ensure_latent_moss_channel(con)
            con.commit()
        finally:
            con.close()


def _ensure_latent_moss_channel(con: sqlite3.Connection) -> None:
    """幂等初始化/同步 Latent MOSS-Image 渠道（遵循 https://latent.moe/docs/api）。"""
    exists = con.execute("SELECT id, adapter FROM image_channels WHERE id='ch_latent'").fetchone()
    if exists:
        return
    img_env = parse_env_file(SOURCE_IMAGE_ENV)
    latent_key = img_env.get("LATENT_API_KEY", "").strip()
    if not latent_key:
        return
    ts = now_iso()
    base = (img_env.get("LATENT_API_BASE") or "https://latent.moe").rstrip("/")
    models = [
        {
            "id": "moss-image",
            "label": "MOSS-Image (4–8步 · Euler+MOSS · 自然语言/Tag)",
            "resolutions": ["portrait", "square", "landscape"],
            "default_resolution": "portrait",
            "max_ref_images": 0,
            "supports_nsfw": False,
            "supports_steps": True,
            "steps_range": [4, 8],
            "default_steps": 4,
            "supports_seed": True,
            "sizes": ["928x1536", "1024x1024", "1536x928"],
            "default_size": "928x1536",
        }
    ]
    cfg = {
        "max_n": 2,
        "sampler": "euler",
        "scheduler": "moss",
        "default_steps": 4,
        "min_steps": 4,
        "max_steps": 8,
        "max_prompt_len": 2000,
    }
    con.execute(
        """
        INSERT INTO image_channels(
            id, name, adapter, base_url, api_key, models_json, default_model,
            config_json, proxy_url, note, expires_at, enabled, sort_order, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', 1, ?, ?, ?)
        """,
        (
            "ch_latent",
            "Latent MOSS",
            "latent_moss",
            base,
            latent_key,
            json.dumps(models, ensure_ascii=False),
            "moss-image",
            json.dumps(cfg, ensure_ascii=False),
            "MOSS-Image（CFG=1，Euler+MOSS，4–8步，支持中/英自然语言与 Tag）；若当前机房直连遇 CF 403，请在下方填 proxy_url",
            50,
            ts,
            ts,
        ),
    )


def _seed_initial_providers(con: sqlite3.Connection) -> None:
    ts = now_iso()

    # 1. Seed LLM providers (AnyRouter Gemini + CNGov MiMo 2.6 Flash) if table is empty
    llm_count = con.execute("SELECT COUNT(*) FROM llm_providers").fetchone()[0]
    if llm_count == 0:
        llm_env = parse_env_file(LLM_INIT_ENV)
        anyrouter_id = "llm_anyrouter"
        cngov_id = "llm_cngov"
        con.execute(
            """
            INSERT INTO llm_providers(
                id, name, protocol, base_url, api_key, models_json, default_model,
                supports_vision, extra_headers_json, system_prompt_override, enabled, sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                anyrouter_id,
                "AnyRouter · Gemini",
                "anthropic_messages",
                "https://anyrouter.top",
                llm_env.get("ANYROUTER_API_KEY", ""),
                json.dumps(
                    [
                        {
                            "id": "gemini-4-neon-cc-format",
                            "label": "Gemini 4 Neon (AnyRouter)",
                            "vision": True,
                        }
                    ],
                    ensure_ascii=False,
                ),
                "gemini-4-neon-cc-format",
                1,
                "{}",
                "",
                1,
                10,
                ts,
                ts,
            ),
        )
        con.execute(
            """
            INSERT INTO llm_providers(
                id, name, protocol, base_url, api_key, models_json, default_model,
                supports_vision, extra_headers_json, system_prompt_override, enabled, sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                cngov_id,
                "CNGov · MiMo",
                "openai_chat",
                "https://cngov.cc.cd/v1",
                llm_env.get("CNGOV_API_KEY", ""),
                json.dumps(
                    [
                        {
                            "id": "mimo-v2.6-flash",
                            "label": "MiMo v2.6 Flash (多模态)",
                            "vision": True,
                        }
                    ],
                    ensure_ascii=False,
                ),
                "mimo-v2.6-flash",
                1,
                "{}",
                "",
                1,
                20,
                ts,
                ts,
            ),
        )
        con.execute(
            "UPDATE app_settings SET v=? WHERE k='default_chat_llm_id' AND v=''",
            (f"{anyrouter_id}::gemini-4-neon-cc-format",),
        )
        con.execute(
            "UPDATE app_settings SET v=? WHERE k='default_vision_llm_id' AND v=''",
            (f"{anyrouter_id}::gemini-4-neon-cc-format",),
        )

    # 2. Seed default image channels in order:
    #    虾登(10) -> 皮皮(20) -> Magius(30) -> MengMa(40) -> Latent(50) -> 小特(60) -> 十七(70)
    img_count = con.execute("SELECT COUNT(*) FROM image_channels").fetchone()[0]
    if img_count == 0:
        img_env = parse_env_file(SOURCE_IMAGE_ENV)
        mengma_models = [
            {
                "id": m,
                "label": f"{m} (锁定 1K)",
                "resolutions": ["1k"],
                "default_resolution": "1k",
                "max_ref_images": 4,
                "supports_nsfw": False,
                "sizes": ["768x1024", "864x1152", "648x1152", "1024x1024", "1152x864", "1152x648"],
                "default_size": "768x1024",
            }
            for m in (
                "gpt-image-2.6-flare",
                "gpt-image-2.6",
                "gpt-image-2.6-sunburst",
                "gpt-image-2.5",
                "gpt-image-2.5-flare",
                "gpt-image-2.5-sunburst",
                "gpt-image-2",
            )
        ]
        channels = [
            (
                "ch_xiadeng",
                "虾登 teleapi",
                "xiadeng",
                (img_env.get("XIAODENG_API_BASE") or "https://ai01.teleapi.top/draw-api").rstrip("/") + "/v1",
                img_env.get("XIAODENG_API_KEY", ""),
                [
                    {
                        "id": img_env.get("XIAODENG_MODEL") or "xiadeng-image-1",
                        "label": "xiadeng-image-1 (不限量 · 4K)",
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 0,
                        "supports_nsfw": False,
                        "sizes": ["2160*3840", "3840*2160", "2048*2048", "1024*1024"],
                        "default_size": img_env.get("XIAODENG_SIZE") or "2160*3840",
                    }
                ],
                img_env.get("XIAODENG_MODEL") or "xiadeng-image-1",
                {
                    "max_n": 2,
                    "response_format": "b64_json",
                    "min_width": int(img_env.get("XIAODENG_MIN_WIDTH") or 1500),
                    "filter_small_default": True,
                    "max_retries": 3,
                    "max_concurrency": 3,
                },
                "不限量主力出图，已内置宽度<1500px自动重出与并发≤3保护",
                "",
                10,
            ),
            (
                "ch_pipi",
                "皮皮智绘",
                "pipi",
                "https://api.pipiwangcom.com/v1",
                img_env.get("PIPI_API_KEY", ""),
                [
                    {
                        "id": "gpt-image",
                        "label": "GPT-Image (1K · 支持参考图改图)",
                        "resolutions": ["1k"],
                        "default_resolution": "1k",
                        "max_ref_images": 4,
                        "supports_nsfw": False,
                        "nsfw_only": False,
                        "sizes": ["1024x1024", "1024x1536", "1536x1024", "3:4", "4:3", "9:16", "16:9", "1:1"],
                        "default_size": "1024x1536",
                    },
                    {
                        "id": "grok-image",
                        "label": "Grok-Image (1K/2K · 改图/可选NSFW)",
                        "resolutions": ["1k", "2k"],
                        "default_resolution": "1k",
                        "max_ref_images": 4,
                        "max_ref_images_2k": 3,
                        "supports_nsfw": True,
                        "nsfw_only": False,
                        "sizes": ["1024x1024", "1024x1536", "1536x1024", "3:4", "4:3", "9:16", "16:9", "1:1"],
                        "default_size": "1024x1536",
                    },
                    {
                        "id": "grok-image-2k",
                        "label": "Grok-Image 2K (2K高清 · 支持3参考图)",
                        "resolutions": ["2k"],
                        "default_resolution": "2k",
                        "max_ref_images": 3,
                        "supports_nsfw": False,
                        "nsfw_only": False,
                        "sizes": ["1024x1024", "1024x1536", "1536x1024", "3:4", "4:3", "9:16", "16:9", "1:1"],
                        "default_size": "1024x1536",
                    },
                    {
                        "id": "grok-image-nsfw",
                        "label": "Grok-Image NSFW (1K纯文生图 · 无限制)",
                        "resolutions": ["1k"],
                        "default_resolution": "1k",
                        "max_ref_images": 0,
                        "supports_nsfw": True,
                        "nsfw_only": True,
                        "sizes": ["1024x1024", "1024x1536", "1536x1024", "3:4", "4:3", "9:16", "16:9", "1:1"],
                        "default_size": "1024x1536",
                    },
                ],
                "grok-image",
                {
                    "max_n": 4,
                    "response_format": "url",
                    "supports_task_poll": True,
                    "task_poll_base": "https://api.pipiwangcom.com",
                    "supports_edits": True,
                },
                "支持 GPT 与 Grok 全模型、1K/2K、图改图与 502/504 任务恢复防重复扣费",
                "",
                20,
            ),
            (
                "ch_magius",
                "Magius 生图",
                "magius",
                (img_env.get("MAGIUS_API_BASE") or "https://img.magius-wing.me/v1").rstrip("/"),
                img_env.get("MAGIUS_API_KEY", ""),
                [
                    {
                        "id": "gpt-image-2.6",
                        "label": "GPT-Image-2.6 (1积分/张 · 支持4参考图 · 防超时异步)",
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 4,
                        "supports_nsfw": False,
                        "sizes": [
                            "1024x1536",
                            "1024x1365",
                            "1024x1792",
                            "1024x1024",
                            "1536x1024",
                            "1365x1024",
                            "1792x1024",
                            "2048x878",
                        ],
                        "default_size": "1024x1536",
                    }
                ],
                "gpt-image-2.6",
                {"max_n": 2, "response_format": "url", "max_concurrency": 4, "supports_edits": True},
                "Magius GPT-Image-2.6，走异步任务接口防 524 超时，支持 1–4 张参考图编辑与实时余额查询",
                "",
                30,
            ),
            (
                "ch_mengma",
                "MengMa 猛犸",
                "mengma",
                (img_env.get("MENGMA_API_BASE") or "https://mengmaai.pro/v1").rstrip("/"),
                img_env.get("MENGMA_API_KEY", ""),
                mengma_models,
                "gpt-image-2.6-flare",
                {"max_n": 4, "locked_tier": "1k", "default_size": "768x1024", "supports_edits": True},
                "猛犸 AI 生图，已严格锁定 1K 画质（默认 768×1024 竖图，1 积分/张），支持参考图编辑",
                "",
                40,
            ),
            (
                "ch_sorenna",
                "sorenna 小特",
                "openai_compat",
                (img_env.get("SORENNA_API_BASE") or "https://sorenna.xyz").rstrip("/") + "/v1",
                img_env.get("SORENNA_API_KEY", ""),
                [
                    {
                        "id": "gpt-image-2.6",
                        "label": "gpt-image-2.6",
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 0,
                        "supports_nsfw": False,
                        "sizes": ["1024x1536", "1536x1024", "1024x1024"],
                        "default_size": img_env.get("SORENNA_SIZE") or "1024x1536",
                    },
                    {
                        "id": "gpt-image-2.6-flare",
                        "label": "gpt-image-2.6-flare",
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 0,
                        "supports_nsfw": False,
                        "sizes": ["1024x1536", "1536x1024", "1024x1024"],
                        "default_size": "1024x1536",
                    },
                    {
                        "id": "gpt-image-2.6-sunburst",
                        "label": "gpt-image-2.6-sunburst",
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 0,
                        "supports_nsfw": False,
                        "sizes": ["1024x1536", "1536x1024", "1024x1024"],
                        "default_size": "1024x1536",
                    },
                ],
                img_env.get("SORENNA_MODEL") or "gpt-image-2.6",
                {"max_n": 4, "response_format": "b64_json"},
                "GPT-Image 2.6 中转，注意到期时间，过期后可在设置页更换 Key 或停用",
                img_env.get("SORENNA_KEY_EXPIRE") or "",
                60,
            ),
            (
                "ch_shiqi",
                "十七生图",
                "openai_compat",
                (img_env.get("SHIQI_API_BASE") or "https://aigpt.552500.xyz").rstrip("/") + "/v1",
                img_env.get("SHIQI_API_KEY", ""),
                [
                    {
                        "id": m,
                        "label": m,
                        "resolutions": ["auto"],
                        "default_resolution": "auto",
                        "max_ref_images": 0,
                        "supports_nsfw": False,
                        "sizes": ["1024x1536", "1536x1024", "1024x1024"],
                        "default_size": "1024x1536",
                    }
                    for m in (
                        "gpt-image-2.6",
                        "gpt-image-2.6-flare",
                        "gpt-image-2.6-sunburst",
                        "gpt-image-2.5",
                        "gpt-image-2",
                    )
                ],
                img_env.get("SHIQI_MODEL") or "gpt-image-2.6",
                {"max_n": 4, "response_format": "b64_json"},
                "ChatGPT2API 生图号池，支持通过 /auth/status 查询剩余生图次数",
                img_env.get("SHIQI_KEY_EXPIRE") or "",
                70,
            ),
        ]
        for cid, name, adapter, base_url, api_key, models, default_model, cfg, note, expires_at, order in channels:
            con.execute(
                """
                INSERT INTO image_channels(
                    id, name, adapter, base_url, api_key, models_json, default_model,
                    config_json, proxy_url, note, expires_at, enabled, sort_order, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, 1, ?, ?, ?)
                """,
                (
                    cid,
                    name,
                    adapter,
                    base_url,
                    api_key,
                    json.dumps(models, ensure_ascii=False),
                    default_model,
                    json.dumps(cfg, ensure_ascii=False),
                    note,
                    expires_at,
                    order,
                    ts,
                    ts,
                ),
            )


def get_settings() -> dict[str, str]:
    con = get_conn()
    try:
        rows = con.execute("SELECT k, v FROM app_settings").fetchall()
        out = dict(DEFAULT_SETTINGS)
        for r in rows:
            out[r["k"]] = r["v"]
        return out
    finally:
        con.close()


def update_settings(patch: dict[str, Any]) -> dict[str, str]:
    with _lock:
        con = get_conn()
        try:
            for k, v in patch.items():
                con.execute(
                    "INSERT INTO app_settings(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                    (str(k), str(v)),
                )
            con.commit()
        finally:
            con.close()
    return get_settings()


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"
