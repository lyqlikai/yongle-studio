from __future__ import annotations

import time
import logging
from typing import Any

import httpx
import jwt
from jwt.algorithms import RSAAlgorithm
from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from .config import load_cf_access_config

logger = logging.getLogger("yongle.security")


class CFAccessVerifier:
    def __init__(self) -> None:
        self._jwks_keys: dict[str, Any] = {}
        self._jwks_fetched_at: float = 0.0
        self._cfg = load_cf_access_config()

    def reload(self) -> None:
        self._cfg = load_cf_access_config()

    @property
    def enabled(self) -> bool:
        return bool(self._cfg["team_domain"] and self._cfg["aud"])

    async def _ensure_jwks(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and self._jwks_keys and (now - self._jwks_fetched_at) < 3600:
            return
        url = f"https://{self._cfg['team_domain']}/cdn-cgi/access/certs"
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            data = resp.json()
        keys: dict[str, Any] = {}
        for k in data.get("keys", []):
            kid = k.get("kid")
            if kid:
                keys[kid] = RSAAlgorithm.from_jwk(k)
        if keys:
            self._jwks_keys = keys
            self._jwks_fetched_at = now

    async def verify_token(self, token: str) -> dict[str, Any]:
        header = jwt.get_unverified_header(token)
        kid = header.get("kid")
        await self._ensure_jwks(force=False)
        pub = self._jwks_keys.get(kid)
        if pub is None:
            await self._ensure_jwks(force=True)
            pub = self._jwks_keys.get(kid)
        if pub is None:
            raise jwt.InvalidTokenError("Unknown Cloudflare Access signing key")
        claims = jwt.decode(
            token,
            key=pub,
            algorithms=["RS256"],
            audience=self._cfg["aud"],
            issuer=f"https://{self._cfg['team_domain']}",
        )
        owner = self._cfg["owner_email"]
        email = (claims.get("email") or "").strip().lower()
        if owner and email != owner:
            raise jwt.InvalidTokenError("Access email not authorized")
        return claims


verifier = CFAccessVerifier()


class CFAccessMiddleware(BaseHTTPMiddleware):
    """
    Origin-side defense-in-depth for Cloudflare Access.
    - /api/health is always allowed on loopback for local systemd health checks.
    - Requests arriving through Cloudflare Tunnel carry CF-Connecting-IP / CF-Ray
      and MUST present a valid signed Cf-Access-Jwt-Assertion matching our AUD & owner email.
    - Pure local loopback test requests (no CF-* proxy headers) are permitted only when
      YONGLE_LOCAL_BYPASS=1 so local smoke tests on 127.0.0.1 work seamlessly.
    """

    async def dispatch(self, request: Request, call_next):
        path = request.url.path
        if path == "/api/health":
            return await call_next(request)

        # Static manifest / favicon / assets can still be protected by CF Access at edge;
        # at origin we strictly enforce JWT on all /api/* and page routes when coming via CF.
        cf_ray = request.headers.get("cf-ray") or request.headers.get("cf-connecting-ip")
        token = (
            request.headers.get("cf-access-jwt-assertion")
            or request.cookies.get("CF_Authorization")
            or ""
        )
        client_host = request.client.host if request.client else ""
        is_loopback = client_host in ("127.0.0.1", "::1", "localhost")

        if verifier.enabled:
            if cf_ray or not (is_loopback and verifier._cfg["bypass_local"]):
                if not token:
                    return JSONResponse(
                        {"detail": "Cloudflare Access authentication required"},
                        status_code=401,
                    )
                try:
                    claims = await verifier.verify_token(token)
                    request.state.user_email = claims.get("email", verifier._cfg["owner_email"])
                except Exception as exc:
                    logger.warning("CF Access JWT rejected: %s", exc)
                    return JSONResponse(
                        {"detail": "Invalid Cloudflare Access token"},
                        status_code=403,
                    )
            else:
                request.state.user_email = verifier._cfg["owner_email"] or "local@loopback"
        else:
            request.state.user_email = verifier._cfg["owner_email"] or "local@dev"

        return await call_next(request)
