from __future__ import annotations

import json
import re
from typing import Any, AsyncIterator

import httpx

# 借鉴 HuanHua-Canvas 的双模式反推系统提示词（要求返回结构化 JSON，方便前端渲染色卡/锚点/一键生图）
REVERSE_FULL_SYSTEM = """你是专业图像分析与 AI 生图提示词撰写专家。根据用户提供的参考图，严格执行四步分析法：
1. 先看全局和主体：媒介、焦点、主体数量、外观、衣着、道具、姿态、视线与遮挡。
2. 再看构图和成像：横竖方向、主体位置占比、取景裁切、机位高低、前中后景、主光方向软硬、明暗关系、主辅色与点缀色。
3. 锁定 3–5 项最影响还原度的核心视觉锚点。
4. 写成一段完整、独立可复制的高保真生图 Prompt（不猜人名、种子、相机型号；遵守干净明亮通透的审美，避免无依据的颗粒/噪点/毛孔/做旧描述）。

你必须只输出一个合法 JSON 对象（不要用 markdown 围栏包裹之外的多余解释），格式严格如下：
{
  "anchors": ["视觉锚点1", "视觉锚点2", "视觉锚点3"],
  "palette": ["#1C2541", "#3A506B", "#E07A5F", "#F2CC8F"],
  "prompt": "完整高保真提示词正文",
  "uncertain": "若有看不清且影响复刻的局部写在这里，否则空字符串"
}
其中 palette 提取图中 4–6 个最具代表性的十六进制 HEX 颜色码（如 #RRGGBB）。"""

REVERSE_STYLE_SYSTEM = """你是专业视觉风格分析师。从参考图中提取可迁移到新主体、新场景上的独立视觉风格与配色规则：
- 严格排除原图具体人物身份、服饰、道具、地点、文字与剧情。
- 聚焦媒介技法、线条笔触、造型语言、材质质感、构图原则、光质反差、色温与后期氛围。
- 将抽象风格词落到可画出的视觉特征；避免使用胶片颗粒、噪点、毛孔、做旧、低饱和等负面词汇。

你必须只输出一个合法 JSON 对象，格式严格如下：
{
  "anchors": ["风格要点1", "风格要点2", "风格要点3", "风格要点4"],
  "palette": ["#1C2541", "#3A506B", "#5BC0BE", "#E07A5F", "#F2CC8F"],
  "prompt": "可直接叠加到任意新主题上的独立风格 Prompt 正文",
  "uncertain": "若有影响风格判断的不确定项写在这里，否则空字符串"
}
其中 palette 提取 4–6 个代表色卡 HEX 色值（#RRGGBB）。"""

EXTRACT_DADIAN_SYSTEM = """你是「永乐大典」生图语料库编辑专家。把用户给出的一段生图提示词拆解成 2–6 条高度可复用的独立词条，归入以下最匹配的分类之一：
scenes（场景）、outfits（服饰）、poses（姿态）、hairs（发型）、lights（光影）、styles（画风风格）、cameras（镜头机位）、hooks（故事亮点）、palette（配色方案）、fabric（布料材质）。
仅输出合法 JSON 数组，每项格式：
[{"lib":"lights","name":"简短中文名(4-12字)","text":"可直接拼装的完整中文描述","tags":["标签1","标签2"]}]"""


def _build_headers(provider: dict[str, Any]) -> dict[str, str]:
    extra = {}
    try:
        extra = json.loads(provider.get("extra_headers_json") or "{}")
    except Exception:
        extra = {}
    headers = {"Content-Type": "application/json", "User-Agent": "YongleStudio/1.0"}
    api_key = (provider.get("api_key") or "").strip()
    proto = provider.get("protocol", "openai_chat")
    if proto == "anthropic_messages":
        if api_key:
            headers["x-api-key"] = api_key
            headers["Authorization"] = f"Bearer {api_key}"
        headers["anthropic-version"] = "2023-06-01"
    elif proto == "gemini_native":
        if api_key:
            headers["x-goog-api-key"] = api_key
    else:
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
    for k, v in extra.items():
        if k and v is not None:
            headers[str(k)] = str(v)
    return headers


def _endpoint_url(provider: dict[str, Any], model: str, stream: bool) -> str:
    base = (provider.get("base_url") or "").strip().rstrip("/")
    proto = provider.get("protocol", "openai_chat")
    if proto == "openai_chat":
        if base.endswith("/chat/completions"):
            return base
        return f"{base}/chat/completions" if base.endswith("/v1") else f"{base}/v1/chat/completions"
    if proto == "openai_responses":
        if base.endswith("/responses"):
            return base
        return f"{base}/responses" if base.endswith("/v1") else f"{base}/v1/responses"
    if proto == "anthropic_messages":
        if base.endswith("/messages"):
            return base
        return f"{base}/messages" if base.endswith("/v1") else f"{base}/v1/messages"
    if proto == "gemini_native":
        action = "streamGenerateContent?alt=sse" if stream else "generateContent"
        if "/v1beta" in base:
            return f"{base}/models/{model}:{action}"
        return f"{base}/v1beta/models/{model}:{action}"
    raise ValueError(f"Unsupported LLM protocol: {proto}")


def _merge_system_into_messages(system_prompt: str, messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """当上游网关（如 MegaSeek）将 system 消息落盘触发虚拟 tool_call 时，把系统指令内联到首条用户消息。"""
    if not system_prompt or not messages:
        return messages
    cloned = [dict(m) for m in messages]
    prefix = f"[创作规则]\n{system_prompt}\n[/创作规则]\n\n请严格遵守上述创作规则并直接回复（不要调用任何外部工具）：\n"
    for m in cloned:
        if m.get("role") == "user":
            m["text"] = prefix + (m.get("text") or "")
            return cloned
    return [{"role": "user", "text": prefix}] + cloned


def _should_inline_system(provider: dict[str, Any], system_prompt: str) -> bool:
    if not system_prompt:
        return False
    base = (provider.get("base_url") or "").lower()
    return "megaseek.dev" in base


def _format_payload(
    proto: str,
    model: str,
    system_prompt: str,
    messages: list[dict[str, Any]],
    stream: bool,
    max_tokens: int = 2400,
) -> dict[str, Any]:
    """
    messages item: {"role": "user"|"assistant", "text": "...", "images": [{"mime": "image/jpeg", "b64": "..."}]}
    """
    if proto == "openai_chat":
        oai_msgs: list[dict[str, Any]] = []
        if system_prompt:
            oai_msgs.append({"role": "system", "content": system_prompt})
        for m in messages:
            imgs = m.get("images") or []
            if imgs:
                parts: list[dict[str, Any]] = [{"type": "text", "text": m.get("text") or ""}]
                for im in imgs:
                    parts.append({
                        "type": "image_url",
                        "image_url": {"url": f"data:{im['mime']};base64,{im['b64']}"},
                    })
                oai_msgs.append({"role": m["role"], "content": parts})
            else:
                oai_msgs.append({"role": m["role"], "content": m.get("text") or ""})
        return {"model": model, "messages": oai_msgs, "stream": stream, "max_tokens": max_tokens}

    if proto == "openai_responses":
        inp: list[dict[str, Any]] = []
        for m in messages:
            content: list[dict[str, Any]] = []
            text_type = "output_text" if m["role"] == "assistant" else "input_text"
            if m.get("text"):
                content.append({"type": text_type, "text": m["text"]})
            for im in m.get("images") or []:
                content.append({
                    "type": "input_image",
                    "image_url": f"data:{im['mime']};base64,{im['b64']}",
                })
            inp.append({"role": m["role"], "content": content})
        payload: dict[str, Any] = {"model": model, "input": inp, "stream": stream}
        if system_prompt:
            payload["instructions"] = system_prompt
        return payload

    if proto == "anthropic_messages":
        ant_msgs: list[dict[str, Any]] = []
        for m in messages:
            imgs = m.get("images") or []
            if imgs:
                blocks: list[dict[str, Any]] = []
                for im in imgs:
                    blocks.append({
                        "type": "image",
                        "source": {"type": "base64", "media_type": im["mime"], "data": im["b64"]},
                    })
                if m.get("text"):
                    blocks.append({"type": "text", "text": m["text"]})
                ant_msgs.append({"role": m["role"], "content": blocks})
            else:
                ant_msgs.append({"role": m["role"], "content": m.get("text") or ""})
        payload = {
            "model": model,
            "max_tokens": max_tokens,
            "messages": ant_msgs,
            "stream": stream,
        }
        if system_prompt:
            payload["system"] = system_prompt
        return payload

    if proto == "gemini_native":
        contents = []
        for m in messages:
            role = "model" if m["role"] == "assistant" else "user"
            parts = []
            for im in m.get("images") or []:
                parts.append({"inlineData": {"mimeType": im["mime"], "data": im["b64"]}})
            if m.get("text"):
                parts.append({"text": m["text"]})
            contents.append({"role": role, "parts": parts})
        payload = {
            "contents": contents,
            "generationConfig": {"maxOutputTokens": max_tokens},
        }
        if system_prompt:
            payload["systemInstruction"] = {"parts": [{"text": system_prompt}]}
        return payload

    raise ValueError(f"Unsupported protocol: {proto}")


def _extract_nonstream_text(proto: str, data: dict[str, Any]) -> str:
    if proto == "openai_chat":
        choices = data.get("choices") or []
        if not choices:
            return ""
        msg = choices[0].get("message") or {}
        content = msg.get("content")
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return "".join(p.get("text", "") for p in content if isinstance(p, dict))
        return ""
    if proto == "openai_responses":
        if isinstance(data.get("output_text"), str):
            return data["output_text"]
        out = []
        for item in data.get("output") or []:
            for part in item.get("content") or []:
                if isinstance(part, dict) and part.get("text"):
                    out.append(part["text"])
        return "".join(out)
    if proto == "anthropic_messages":
        return "".join(
            b.get("text", "")
            for b in (data.get("content") or [])
            if isinstance(b, dict) and b.get("type") == "text"
        )
    if proto == "gemini_native":
        cands = data.get("candidates") or []
        if not cands:
            return ""
        parts = (cands[0].get("content") or {}).get("parts") or []
        return "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    return ""


async def complete_llm(
    provider: dict[str, Any],
    model: str,
    system_prompt: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 2400,
    timeout: float = 120.0,
) -> str:
    proto = provider.get("protocol", "openai_chat")
    url = _endpoint_url(provider, model, stream=False)
    headers = _build_headers(provider)
    eff_sys, eff_msgs = system_prompt, messages
    if proto == "openai_chat" and _should_inline_system(provider, system_prompt):
        eff_sys, eff_msgs = "", _merge_system_into_messages(system_prompt, messages)
    payload = _format_payload(proto, model, eff_sys, eff_msgs, stream=False, max_tokens=max_tokens)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        resp = await client.post(url, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"LLM HTTP {resp.status_code}: {resp.text[:400]}")
        data = resp.json()
    return _extract_nonstream_text(proto, data).strip()


async def stream_llm(
    provider: dict[str, Any],
    model: str,
    system_prompt: str,
    messages: list[dict[str, Any]],
    max_tokens: int = 2400,
    timeout: float = 150.0,
) -> AsyncIterator[str]:
    proto = provider.get("protocol", "openai_chat")
    url = _endpoint_url(provider, model, stream=True)
    headers = _build_headers(provider)
    eff_sys, eff_msgs = system_prompt, messages
    if proto == "openai_chat" and _should_inline_system(provider, system_prompt):
        eff_sys, eff_msgs = "", _merge_system_into_messages(system_prompt, messages)
    payload = _format_payload(proto, model, eff_sys, eff_msgs, stream=True, max_tokens=max_tokens)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        async with client.stream("POST", url, headers=headers, json=payload) as resp:
            if resp.status_code >= 400:
                body = (await resp.aread()).decode("utf-8", "ignore")
                raise RuntimeError(f"LLM HTTP {resp.status_code}: {body[:400]}")
            async for raw_line in resp.aiter_lines():
                line = raw_line.strip()
                if not line or not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if not data_str or data_str == "[DONE]":
                    continue
                try:
                    ev = json.loads(data_str)
                except Exception:
                    continue
                chunk = ""
                if proto == "openai_chat":
                    ch = (ev.get("choices") or [{}])[0]
                    chunk = (ch.get("delta") or {}).get("content") or ""
                elif proto == "openai_responses":
                    if ev.get("type") == "response.output_text.delta":
                        chunk = ev.get("delta") or ""
                elif proto == "anthropic_messages":
                    if ev.get("type") == "content_block_delta":
                        delta = ev.get("delta") or {}
                        if delta.get("type") == "text_delta":
                            chunk = delta.get("text") or ""
                elif proto == "gemini_native":
                    cands = ev.get("candidates") or []
                    if cands:
                        parts = (cands[0].get("content") or {}).get("parts") or []
                        chunk = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
                if chunk:
                    yield chunk


async def test_llm_provider(provider: dict[str, Any], model: str | None = None) -> dict[str, Any]:
    target_model = model or provider.get("default_model") or ""
    if not target_model:
        models = json.loads(provider.get("models_json") or "[]")
        if models:
            target_model = models[0]["id"]
    if not target_model:
        return {"ok": False, "error": "未配置模型 ID"}
    try:
        reply = await complete_llm(
            provider,
            target_model,
            "Reply with OK only.",
            [{"role": "user", "text": "ping"}],
            max_tokens=256,
            timeout=25.0,
        )
        return {"ok": True, "model": target_model, "reply": reply[:80]}
    except Exception as exc:
        return {"ok": False, "model": target_model, "error": str(exc)[:300]}


def parse_json_block(text: str) -> Any:
    s = (text or "").strip()
    # Try fenced json first
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", s)
    if m:
        s = m.group(1).strip()
    try:
        return json.loads(s)
    except Exception:
        # Try first { ... } or [ ... ]
        for open_c, close_c in (("{", "}"), ("[", "]")):
            i = s.find(open_c)
            j = s.rfind(close_c)
            if i != -1 and j > i:
                try:
                    return json.loads(s[i : j + 1])
                except Exception:
                    pass
    return None


def extract_prompt_card(text: str) -> str:
    m = re.search(r"```(?:prompt|text)?\s*([\s\S]*?)```", text or "")
    if m:
        return m.group(1).strip()
    return ""
