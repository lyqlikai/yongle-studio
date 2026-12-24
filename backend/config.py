from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(os.getenv("YONGLE_STUDIO_HOME", "/opt/yongle-studio")).resolve()
DATA_DIR = Path(os.getenv("YONGLE_DATA_DIR", str(BASE_DIR / "data"))).resolve()
GALLERY_DIR = DATA_DIR / "gallery"
THUMBS_DIR = GALLERY_DIR / "thumbs"
REVERSE_DIR = DATA_DIR / "reverse"
SECRETS_DIR = BASE_DIR / "secrets"
FRONTEND_DIST = Path(os.getenv("YONGLE_FRONTEND_DIST", str(BASE_DIR / "frontend-dist"))).resolve()

STUDIO_DB_PATH = DATA_DIR / "studio.db"
DADIAN_DB_PATH = DATA_DIR / "dadian.db"

SOURCE_IMAGE_ENV = Path(os.getenv("YONGLE_IMAGE_ENV", "/opt/yongle/image_apis.env"))
LLM_INIT_ENV = SECRETS_DIR / "llm-init.env"
CF_ACCESS_ENV = SECRETS_DIR / "cf-access.env"


def parse_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip().strip("'\"")
    return out


def load_cf_access_config() -> dict[str, str]:
    cfg = parse_env_file(CF_ACCESS_ENV)
    return {
        "team_domain": os.getenv("CF_ACCESS_TEAM_DOMAIN", cfg.get("CF_ACCESS_TEAM_DOMAIN", "")).strip(),
        "aud": os.getenv("CF_ACCESS_AUD", cfg.get("CF_ACCESS_AUD", "")).strip(),
        "owner_email": os.getenv("CF_OWNER_EMAIL", cfg.get("CF_OWNER_EMAIL", "")).strip().lower(),
        "bypass_local": os.getenv("YONGLE_LOCAL_BYPASS", "1").strip() == "1",
    }


def ensure_dirs() -> None:
    for d in (DATA_DIR, GALLERY_DIR, THUMBS_DIR, REVERSE_DIR):
        d.mkdir(parents=True, exist_ok=True)
