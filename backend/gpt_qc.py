#!/usr/bin/env python3
"""gpt-image 提示词质检器（skill: gpt-prompt-qc 的确定性实现）

用法:
  python3 gpt_qc.py check <pool.json|txt>         # 只体检，打印风险分布 + 样例句
  python3 gpt_qc.py fix   <in.json> <out.json>    # 自动改写（去触发词 + 补槽位 + 补 Constraints）
  python3 gpt_qc.py gate  <in.json>               # 门禁：high>0 时 exit 2（批量开跑前用）

pool.json 支持 ["prompt", ...] 或 [{"prompt": "...", ...}, ...]（保留其余字段）。
"""
from __future__ import annotations

import json
import re
import sys
from typing import Any

# ---------- A 油光 ----------
OILY = {
    "flawless": "clean", "perfect skin": "even skin", "glowing skin": "soft sheen",
    "glowing": "softly lit", "radiant": "evenly lit", "dewy": "lightly hydrated",
    "wet look": "", "glossy": "smooth", "shiny skin": "soft sheen skin",
    "porcelain": "fair", "airbrushed": "", "beauty filter": "", "glamour studio lighting": "soft studio lighting",
    "direct flash": "soft diffused light", "harsh specular highlights": "soft highlights",
    "完美无瑕": "肤质均匀", "水光肌": "自然哑光肌", "水光": "柔光", "奶油肌": "自然肤质", "磨皮": "",
    "美颜": "", "油亮": "柔和", "every pore": "natural skin texture",
    "hyper-detailed skin": "natural skin texture", "毛孔极致清晰": "自然皮肤纹理",
    "bloom": "柔和光斑(仅背景光源)", "辉光": "背景光源柔光", "光晕": "背景光源柔光",
    "高精度 pbr": "材质细节(仅主体近景)", "pbr": "材质细节(仅主体近景)",
}
# ---------- B 发脏 ----------
DIRTY = {
    "film grain": "", "35mm film": "", "analog": "", "high iso": "", "gritty": "",
    "vintage": "", "weathered": "", "胶片": "", "做旧": "", "颗粒感": "",
    "extremely detailed": "detailed on the subject only", "ultra-detailed": "detailed on the subject only",
    "dense texture": "texture on the subject only", "rich details": "controlled detail",
    "高密度细节": "主体细节清晰", "细节丰富": "主体细节清晰", "极其复杂": "层次清楚",
    "密集纹理": "材质纹理(仅主体)", "subtle surface texture": "clean smooth surface",
    "微妙表面纹理": "干净平滑表面",
}
# ---------- C 涂抹 ----------
SMEAR = {
    "painterly": "", "brushstrokes": "", "oil painting": "", "dreamy soft focus": "soft background blur",
    "油画": "", "笔触": "", "朦胧柔焦": "", "ultra smooth": "smooth", "silky skin": "smooth skin",
    "极致光滑": "细腻", "过度锐化": "",
}
QUALITY_STACK = ["8k", "超清", "超高清", "masterpiece", "best quality", "最高画质", "超精细",
                 "hyper detailed", "ultra detailed", "stunning", "绝美", "高级感", "大片感",
                 "absurdres", "hdr"]
SD_SYNTAX = [r"\(\s*[\w\s]+:\s*\d+(\.\d+)?\s*\)", r"<lora:", r"\blora\b", r":\s*1\.\d\s*\)"]
GLOW_GROUP = ["bloom", "辉光", "光晕", "god rays", "丁达尔", "glow", "泛光"]
MEDIUM_GROUP = ["超写实", "电影级cg", "写实cg", "3d渲染", "3d半写实", "cg厚涂", "厚涂", "数字艺术"]
BG_WORDS = ["背景", "background", "scene", "房间", "room", "街", "street", "森林", "海边", "海",
            "天空", "sky", "墙", "wall", "studio", "棚", "庭院", "教室", "咖啡", "夜景", "窗"]
LIGHT_WORDS = ["光", "light", "lit", "sun", "灯", "lamp", "shadow", "影", "亮"]
FOCUS_WORDS = ["焦点", "focus", "景深", "depth of field", "虚化", "blur", "清晰"]
CONSTRAINT_WORDS = ["constraints", "不要", "no ", "avoid", "禁", "无文字", "无水印", "四肢完整"]

CLEAN_DETAIL = ("皮肤与材质保持自然哑光质感，只有柔和的环境反光，高光集中在鼻尖与唇部，"
                "不铺到额头与双颊；细节只落在主体与近景，背景做减法保持干净；"
                "色彩过渡干净、层次清楚")
CLEAN_CONSTRAINTS = ("Constraints: no greasy or waxy skin, no harsh specular highlights, "
                     "no plastic look, no noise, no grain, no muddy colors, no blotchy shadows, "
                     "no chaotic high-frequency detail, no smeared or melted details, "
                     "no text, no watermark, no logos")

_CATEGORY_LABELS = {
    "oily": "油光触发词",
    "dirty": "发脏触发词",
    "smear": "涂抹触发词",
    "quality": "质量堆词",
    "sd": "SD权重语法",
    "missing": "缺槽位",
    "stack": "效果/媒介堆叠",
    "conflict": "描述冲突",
}

_LEVEL_LABELS = {
    "high": "高风险",
    "medium": "中风险",
    "low": "低风险",
}


def lc(s: str) -> str:
    return s.lower()


def analyze(p: str) -> tuple[str, dict[str, list[str]]]:
    """返回 (level, findings)"""
    t = lc(p)
    # 否定段先剥掉：Constraints 里的 "no harsh specular highlights" 不是风险词
    t_neg = re.sub(r"\bno [a-z0-9 ,\-]{0,80}", " ", t)
    t_neg = re.sub(r"无[\u4e00-\u9fa5]{1,6}", " ", t_neg)
    t_neg = re.sub(r"(不要|避免)[\u4e00-\u9fa5]{1,8}", " ", t_neg)
    f: dict[str, list[str]] = {
        "oily": [], "dirty": [], "smear": [], "quality": [], "sd": [],
        "missing": [], "stack": [], "conflict": [],
    }
    tw = t_neg  # 用于词库匹配（已剥否定段）
    SCOPE = ("有限", "只在", "仅", "不扩散", "背景", "边缘", "不铺", "局部")
    for k in OILY:
        if k in tw:
            # 效果词划了范围就不算全域生效风险
            scoped = False
            for m in re.finditer(re.escape(k), t):
                tail = t[m.end():m.end() + 10]
                if any(s in tail for s in SCOPE):
                    scoped = True
            if not scoped:
                f["oily"].append(k)
    for k in DIRTY:
        if k in tw:
            f["dirty"].append(k)
    STYLE_TAIL = ("感", "风", "质", "般", "味", "画")
    for k in SMEAR:
        if k in tw:
            if k in ("油画", "笔触"):
                # 只当媒介词用才拦；"挂满油画的走廊" 这类场景道具放过
                hit = False
                for m in re.finditer(re.escape(k), t):
                    if any(s in t[m.end():m.end() + 3] for s in STYLE_TAIL):
                        hit = True
                if hit:
                    f["smear"].append(k)
            else:
                f["smear"].append(k)
    qs = [k for k in QUALITY_STACK if k in tw]
    if len(qs) >= 2:
        f["quality"] = qs
    for patt in SD_SYNTAX:
        if re.search(patt, tw):
            f["sd"].append(patt)
    if not any(w in t for w in BG_WORDS):
        f["missing"].append("背景/场景未交代")
    if not any(w in t for w in LIGHT_WORDS):
        f["missing"].append("光源方向/大小未交代")
    if not any(w in t for w in FOCUS_WORDS):
        f["missing"].append("焦点/景深未交代")
    if not any(w in t for w in CONSTRAINT_WORDS):
        f["missing"].append("缺 Constraints 段")
    g = [k for k in GLOW_GROUP if k in tw]
    if len(g) >= 3:
        f["stack"].append("光效堆叠:" + "/".join(g))
    m = [k for k in MEDIUM_GROUP if k in tw]
    if len(set(m)) >= 3:
        f["stack"].append("媒介堆叠:" + "/".join(sorted(set(m))))
    if re.search(r"哑光|matte", t) and re.search(r"水光|dewy|glowing|glossy", t):
        f["conflict"].append("哑光 vs 水光/油亮")
    hybrid = ("半写实" in t) or ("2.5d" in t) or ("2.5D" in p)
    if not hybrid and re.search(r"photorealistic|写实", t) and re.search(r"二次元|anime|动画", t):
        f["conflict"].append("写实 vs 二次元（需明确主媒介）")
    if re.search(r"全景清晰|sharp focus throughout", t) and re.search(r"浅景深|shallow depth of field", t):
        f["conflict"].append("全景清晰 vs 浅景深")

    if f["oily"] or f["dirty"] or f["smear"] or f["conflict"] or f["stack"] or len(f["missing"]) >= 2:
        level = "high"
    elif f["quality"] or f["missing"] or f["sd"]:
        level = "medium"
    else:
        level = "low"
    return level, f


def fix(p: str) -> str:
    out = p
    for k, v in list(OILY.items()) + list(DIRTY.items()) + list(SMEAR.items()):
        if k in lc(out):
            out = re.sub(re.escape(k), v, out, flags=re.I)
    # 清理 SD 权重/LoRA 语法
    out = re.sub(r"<lora:[^>]+>", "", out, flags=re.I)
    out = re.sub(r"\(\s*([^():]+?)\s*:\s*\d+(?:\.\d+)?\s*\)", r"\1", out)
    # 去重质量堆词
    for k in QUALITY_STACK:
        out = re.sub(r"[,，\s]*" + re.escape(k) + r"[,，\s]*", "，", out, flags=re.I)
    out = re.sub(r"，{2,}", "，", out).strip(" ，,")
    if not any(w in lc(out) for w in ["焦点", "focus", "清晰", "sharp"]):
        out += "；主体面部清晰对焦，背景轻轻虚化"
    if "皮肤与材质保持自然哑光质感" not in out:
        out += "；" + CLEAN_DETAIL
    if "constraints" not in lc(out):
        out += "。" + CLEAN_CONSTRAINTS
    return out


def _compact_findings(findings: dict[str, list[str]]) -> dict[str, list[str]]:
    return {k: v for k, v in findings.items() if v}


def _format_findings_brief(findings: dict[str, list[str]]) -> str:
    parts = []
    for k, vals in findings.items():
        if not vals:
            continue
        label = _CATEGORY_LABELS.get(k, k)
        sample = "、".join(vals[:3]) + ("…" if len(vals) > 3 else "")
        parts.append(f"{label}({sample})")
    return "；".join(parts)


def qc_prompt(prompt: str, auto_fix: bool = True) -> dict[str, Any]:
    """对单条提示词执行质检；当 auto_fix=True 且存在中/高风险时自动改写并复检。"""
    raw = (prompt or "").strip()
    if not raw:
        return {
            "original": "",
            "prompt": "",
            "level_before": "low",
            "level_after": "low",
            "fixed": False,
            "findings_before": {},
            "findings_after": {},
            "summary": "提示词为空",
        }
    level_before, findings_before = analyze(raw)
    compact_before = _compact_findings(findings_before)

    final_text = raw
    fixed = False
    if auto_fix and (level_before != "low" or bool(compact_before)):
        candidate = fix(raw)
        if candidate != raw:
            final_text = candidate
            fixed = True

    level_after, findings_after = analyze(final_text)
    compact_after = _compact_findings(findings_after)

    if fixed:
        brief = _format_findings_brief(compact_before)
        summary = (
            f"已自动质检修复（{_LEVEL_LABELS[level_before]} → {_LEVEL_LABELS[level_after]}）"
            + (f"：{brief}" if brief else "")
        )
    elif level_before == "low":
        summary = "质检通过（低风险，无需修改）"
    else:
        brief = _format_findings_brief(compact_before)
        summary = f"质检检出{_LEVEL_LABELS[level_before]}" + (f"：{brief}" if brief else "")

    return {
        "original": raw,
        "prompt": final_text,
        "level_before": level_before,
        "level_after": level_after,
        "fixed": fixed,
        "findings_before": compact_before,
        "findings_after": compact_after,
        "summary": summary,
    }


def replace_prompt_card_in_text(full_text: str, new_card: str) -> str:
    """将回复文本中的 ```prompt ... ``` 代码块替换为质检后的提示词，保持展示一致。"""
    if not full_text or not new_card:
        return full_text
    pattern = re.compile(r"(```(?:prompt|text)?\s*\n?)([\s\S]*?)(\n?```)")
    if pattern.search(full_text):
        return pattern.sub(lambda m: f"{m.group(1)}{new_card}\n```", full_text, count=1)
    return full_text


def load(path: str) -> list[dict[str, Any]]:
    raw = open(path, encoding="utf-8").read()
    try:
        d = json.loads(raw)
    except Exception:
        return [{"prompt": ln.strip()} for ln in raw.splitlines() if ln.strip()]
    if isinstance(d, dict):
        d = d.get("items") or d.get("prompts") or list(d.values())
    return [x if isinstance(x, dict) else {"prompt": x} for x in d]


def cmd_check(path: str) -> int:
    items = load(path)
    levels = {"high": 0, "medium": 0, "low": 0}
    buckets: dict[str, list[tuple[int, dict[str, list[str]]]]] = {"high": [], "medium": [], "low": []}
    for i, it in enumerate(items):
        lv, f = analyze(it["prompt"])
        levels[lv] += 1
        buckets[lv].append((i, f))
    print(json.dumps({"total": len(items), **levels}, ensure_ascii=False))
    for lv in ("high", "medium"):
        for i, f in buckets[lv][:4]:
            print(f"  [{lv}] #{i} " + "; ".join(f"{k}={v}" for k, v in f.items() if v))
    return 0


def cmd_fix(src: str, dst: str) -> int:
    items = load(src)
    for it in items:
        it["prompt_qc"] = it["prompt"]
        it["prompt"] = fix(it["prompt"])
    json.dump(items, open(dst, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    before = sum(1 for it in items if analyze(it["prompt_qc"])[0] == "high")
    after = sum(1 for it in items if analyze(it["prompt"])[0] == "high")
    print(json.dumps({"items": len(items), "high_before": before, "high_after": after}, ensure_ascii=False))
    return 0


def cmd_gate(path: str) -> int:
    items = load(path)
    h = [i for i, it in enumerate(items) if analyze(it["prompt"])[0] == "high"]
    print(json.dumps({"total": len(items), "high": len(h), "first": h[:5]}, ensure_ascii=False))
    return 2 if h else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    c = sys.argv[1]
    if c == "check":
        sys.exit(cmd_check(sys.argv[2]))
    if c == "fix":
        sys.exit(cmd_fix(sys.argv[2], sys.argv[3]))
    if c == "gate":
        sys.exit(cmd_gate(sys.argv[2]))
    print(__doc__)
