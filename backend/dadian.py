from __future__ import annotations

import json
import math
import random
import re
import sqlite3
from typing import Any

from .config import DADIAN_DB_PATH

# ---------------------------------------------------------------- 美感红线清洗（完整继承 beauty_rules.py）
BEAUTY_RULES = [
    (r"胶片质感[，,]?", "柔光质感，", 0),
    (r"胶片颗粒感?", "", 0),
    (r"颗粒感?很?细(密|腻)?[，,]?", "", 0),
    (r"颗粒", "", 0),
    (r"噪点", "", 0),
    (r"胶片", "", 0),
    (r"哑光(的)?肤色", "柔光肤色", 0),
    (r"哑光(的)?", "柔光", 0),
    (r"磨砂(的)?", "柔光", 0),
    (r"毛孔(很)?细腻", "肤质细腻水润", 0),
    (r"毛孔", "", 0),
    (r"35mm\s*film\s*grain", "smooth skin", re.I),
    (r"film\s*grain", "", re.I),
    (r"subtle\s+grain", "", re.I),
    (r"visible\s+pores?", "flawless smooth skin", re.I),
    (r"peach\s+fuzz", "", re.I),
    (r"Kodak\s+Portra\s*400\s*color\s*grade", "clean natural color grade", re.I),
    (r"Portra\s*400", "", re.I),
    (r"\bpores?\b", "", re.I),
    (r"\bgrain\b", "soft texture", re.I),
    (r"\bmatte\s+(skin|face)\b", "soft dewy skin", re.I),
    (r"复古(港风|赛博|胶片|风)?", "", 0),
    (r"怀旧(风)?", "", 0),
    (r"vintage", "", re.I),
    (r"retro", "", re.I),
    (r"做旧", "", 0),
    (r"低饱和", "通透", 0),
    (r"暗部有层次", "层次细腻", 0),
    (r"暗部", "层次", 0),
]

BEAUTY_BANNED = [
    "复古", "怀旧", "做旧", "vintage", "retro", "低饱和", "胶片", "颗粒", "噪点",
    "毛孔", "哑光", "磨砂", "film grain", "grain", "matte skin", "pores", "pore",
    "peach fuzz", "portra",
]

# 尺度自动判定（完整继承 nsfw.py）
NSFW_L3 = (
    "插入", "抽插", "抽送", "内射", "射精", "射在", "口交", "口活", "口爆", "颜射",
    "肛", "后穴", "菊穴", "潮吹", "淫水", "精液", "鸡巴", "肉棒", "龟头", "舔阴",
    "性交", "做爱", "肏", "操进", "骑乘", "自慰", "开腿", "肉感插入", "含着", "套弄",
    "乳头", "阴蒂", "阴道", "小穴", "骚穴", "干一", "打炮",
)
NSFW_L2 = (
    "裸露", "半裸", "全裸", "一丝不挂", "脱到", "褪下", "扯开", "乳房", "奶子", "臀",
    "大腿根", "内裤", "胸罩", "bra", "情趣", "透视", "湿透", "贴身", "勾引", "撩起",
    "跨坐", "骑在", "压在身上", "舔", "咬唇", "喘息", "呻吟", "发情", "欲望",
)
NSFW_L1 = (
    "吊带", "露肩", "露腰", "短裙", "热裤", "深V", "低胸", "紧身", "若隐若现",
    "妩媚", "撩人", "眼神", "靠近", "耳边", "锁骨", "肩线", "腰线", "翘臀",
)

LIB_LABELS = {
    "scenes": "场景",
    "poses": "姿态",
    "hooks": "故事亮点",
    "outfits": "服饰",
    "figures": "人物原型",
    "hairs": "发型",
    "lights": "光影",
    "styles": "画风风格",
    "cameras": "镜头机位",
    "models": "模型规范",
    "headwear": "头饰",
    "bodies": "身材曲线",
    "fabric": "布料材质",
    "pattern": "纹样图案",
    "makeup": "妆容",
    "palette": "配色方案",
    "temper": "气质神态",
    "waist": "腰臀细节",
}

SCENE_OUTFIT = {
    "赛博朋克": ("armor", "suit", "shorts", "pants", "skirt"),
    "科幻": ("armor", "suit", "pants", "shorts"),
    "奇幻魔法": ("robe", "dress", "armor", "skirt"),
    "仙侠国风": ("robe", "skirt", "dress"),
    "东方宫廷": ("robe", "skirt", "dress"),
    "森林精灵": ("robe", "dress", "skirt"),
    "天使圣殿": ("robe", "dress"),
    "恶魔地狱": ("robe", "armor", "dress", "swim"),
    "深海幻境": ("swim", "dress", "robe"),
    "蒸汽朋克": ("armor", "pants", "suit", "skirt"),
    "海盗航海": ("pants", "shorts", "armor", "suit", "swim"),
    "荒漠异域": ("robe", "pants", "skirt", "dress"),
    "都会夜色": ("suit", "skirt", "dress", "shorts", "pants", "robe"),
    "学院校园": ("skirt", "suit", "shorts"),
    "咖啡甜品": ("skirt", "dress", "suit", "pants"),
    "舞台演艺": ("dress", "dance", "suit", "skirt", "shorts"),
    "现代运动": ("shorts", "swim", "dance", "armor"),
}

COUNTRIES = ["中国", "日本", "韩国", "东亚"]
BODY_FALLBACK = ["身姿纤细修长、腰臀比例优雅", "体态轻盈匀称、线条柔和流畅"]
POSE_VERBS = ("站", "走", "坐", "躺", "跪", "蹲", "趴", "卧")

LIGHT_REQ = [
    (("雾气", "雾气被光", "水汽"), ("water", "steam")),
    (("霓虹",), ("neon",)),
    (("水下", "水底"), ("water",)),
    (("熔岩",), ("lava",)),
    (("火把", "烛火"), ("wall",)),
    (("雪地",), ("snow",)),
    (("探照灯", "聚光灯"), ("sealed",)),
    (("屏幕", "仪表盘", "指示灯"), ("sealed", "in")),
]

EN_FRAME = {"特写": "close-up", "半身": "upper body", "全身": "full body"}
EN_LIGHT = {"out": "natural daylight", "in": "soft indoor lighting", "night": "dramatic night lighting", "neon": "neon rim lighting"}


def beauty_clean(text: str) -> tuple[str, int]:
    if not text:
        return text, 0
    s = text
    hits = 0
    for pat, rep, flags in BEAUTY_RULES:
        new = re.sub(pat, rep, s, flags=flags)
        if new != s:
            hits += 1
            s = new
    s = re.sub(r"[，,]{2,}", "，", s)
    s = re.sub(r"[，,]\s*$", "", s)
    s = re.sub(r"、{2,}", "、", s)
    s = re.sub(r"\s{2,}", " ", s)
    return s.strip(" ，,、"), hits


def guess_nsfw(text: str) -> int:
    t = text or ""
    for words, lvl in ((NSFW_L3, 3), (NSFW_L2, 2), (NSFW_L1, 1)):
        if any(w in t for w in words):
            return lvl
    return 0


def _conn() -> sqlite3.Connection:
    con = sqlite3.connect(str(DADIAN_DB_PATH), check_same_thread=False, timeout=20.0)
    con.row_factory = sqlite3.Row
    return con


def _parse_row(r: sqlite3.Row) -> dict[str, Any]:
    def _j(val, default):
        try:
            return json.loads(val) if val else default
        except Exception:
            return default

    return {
        "id": r["id"],
        "lib": r["lib"],
        "parent_id": r["parent_id"],
        "name": r["name"],
        "text": r["text"],
        "tags": _j(r["tags"], []),
        "needs": _j(r["needs"], []),
        "nsfw": int(r["nsfw"] or 0),
        "state": r["state"],
        "source": r["source"],
        "body": _j(r["body"], {}),
        "hits": int(r["hits"] or 0),
        "prio": int(r["prio"] or 0) if "prio" in r.keys() else 0,
        "created_at": r["created_at"],
        "updated_at": r["updated_at"],
    }


def get_summary() -> dict[str, Any]:
    con = _conn()
    try:
        rows = con.execute(
            "SELECT lib, COUNT(*) AS cnt FROM items WHERE state='active' GROUP BY lib ORDER BY cnt DESC"
        ).fetchall()
        libs = [
            {"lib": r["lib"], "label": LIB_LABELS.get(r["lib"], r["lib"]), "count": r["cnt"]}
            for r in rows
        ]
        total = sum(x["count"] for x in libs)
        banned_cnt = con.execute("SELECT COUNT(*) FROM banned_words").fetchone()[0]
        mains = [
            {"id": r["id"], "name": r["name"]}
            for r in con.execute(
                "SELECT id, name FROM items WHERE lib='scenes' AND parent_id IS NULL AND state='active' ORDER BY id"
            ).fetchall()
        ]
        return {"total": total, "libs": libs, "banned_count": banned_cnt, "main_scenes": mains}
    finally:
        con.close()


def list_items(
    lib: str | None = None,
    q: str | None = None,
    nsfw_max: int | None = None,
    state: str = "active",
    limit: int = 80,
    offset: int = 0,
) -> dict[str, Any]:
    con = _conn()
    try:
        where = ["1=1"]
        params: list[Any] = []
        if lib:
            where.append("lib = ?")
            params.append(lib)
        if state and state != "all":
            where.append("state = ?")
            params.append(state)
        if nsfw_max is not None:
            where.append("nsfw <= ?")
            params.append(int(nsfw_max))
        if q:
            like = f"%{q.strip()}%"
            where.append("(name LIKE ? OR text LIKE ? OR tags LIKE ?)")
            params.extend([like, like, like])
        wsql = " AND ".join(where)
        total = con.execute(f"SELECT COUNT(*) FROM items WHERE {wsql}", params).fetchone()[0]
        rows = con.execute(
            f"SELECT * FROM items WHERE {wsql} ORDER BY prio DESC, id DESC LIMIT ? OFFSET ?",
            params + [limit, offset],
        ).fetchall()
        return {"total": total, "items": [_parse_row(r) for r in rows]}
    finally:
        con.close()


def create_item(data: dict[str, Any]) -> dict[str, Any]:
    lib = (data.get("lib") or "").strip()
    name = (data.get("name") or "").strip()
    text = (data.get("text") or "").strip()
    if not lib or not name:
        raise ValueError("分类(lib)和名称(name)不能为空")
    tags = data.get("tags") or []
    needs = data.get("needs") or []
    body = data.get("body") or {}
    nsfw = data.get("nsfw")
    if nsfw is None:
        nsfw = guess_nsfw(name + " " + text)
    prio = int(data.get("prio") or 0)
    parent_id = data.get("parent_id")
    con = _conn()
    try:
        cur = con.execute(
            """
            INSERT INTO items(lib, parent_id, name, text, tags, needs, nsfw, state, source, body, prio, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 'studio', ?, ?, datetime('now'), datetime('now'))
            """,
            (
                lib,
                parent_id,
                name,
                text,
                json.dumps(tags, ensure_ascii=False),
                json.dumps(needs, ensure_ascii=False),
                int(nsfw),
                json.dumps(body, ensure_ascii=False),
                prio,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM items WHERE id=?", (cur.lastrowid,)).fetchone()
        return _parse_row(row)
    finally:
        con.close()


def update_item(item_id: int, data: dict[str, Any]) -> dict[str, Any]:
    con = _conn()
    try:
        old = con.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        if not old:
            raise KeyError("词条不存在")
        parsed = _parse_row(old)
        name = (data.get("name") if "name" in data else parsed["name"]).strip()
        text = (data.get("text") if "text" in data else parsed["text"]).strip()
        lib = (data.get("lib") if "lib" in data else parsed["lib"]).strip()
        tags = data.get("tags") if "tags" in data else parsed["tags"]
        needs = data.get("needs") if "needs" in data else parsed["needs"]
        body = data.get("body") if "body" in data else parsed["body"]
        nsfw = int(data["nsfw"]) if "nsfw" in data and data["nsfw"] is not None else parsed["nsfw"]
        prio = int(data["prio"]) if "prio" in data and data["prio"] is not None else parsed["prio"]
        state = data.get("state") or parsed["state"]
        con.execute(
            """
            UPDATE items
            SET lib=?, name=?, text=?, tags=?, needs=?, nsfw=?, prio=?, state=?, body=?, updated_at=datetime('now')
            WHERE id=?
            """,
            (
                lib,
                name,
                text,
                json.dumps(tags, ensure_ascii=False),
                json.dumps(needs, ensure_ascii=False),
                nsfw,
                prio,
                state,
                json.dumps(body, ensure_ascii=False),
                item_id,
            ),
        )
        con.commit()
        row = con.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        return _parse_row(row)
    finally:
        con.close()


def delete_item(item_id: int) -> None:
    con = _conn()
    try:
        con.execute("DELETE FROM items WHERE id=?", (item_id,))
        con.commit()
    finally:
        con.close()


def list_banned_words() -> list[dict[str, Any]]:
    con = _conn()
    try:
        rows = con.execute("SELECT word, note, created_at FROM banned_words ORDER BY word").fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def add_banned_word(word: str, note: str = "") -> list[dict[str, Any]]:
    w = (word or "").strip()
    if not w:
        raise ValueError("禁词不能为空")
    con = _conn()
    try:
        con.execute(
            "INSERT OR REPLACE INTO banned_words(word, note, created_at) VALUES(?, ?, datetime('now'))",
            (w, note.strip()),
        )
        con.commit()
    finally:
        con.close()
    return list_banned_words()


def remove_banned_word(word: str) -> list[dict[str, Any]]:
    con = _conn()
    try:
        con.execute("DELETE FROM banned_words WHERE word=?", (word,))
        con.commit()
    finally:
        con.close()
    return list_banned_words()


# ---------------------------------------------------------------- 智能检索（给提示词专家注入语料）
def retrieve_context_for_chat(user_query: str, nsfw_cap: int = 1, per_lib: int = 3) -> dict[str, Any]:
    """根据用户聊天内容从永乐大典检索相关素材，没命中关键词时随机抽精品作为灵感池。"""
    con = _conn()
    try:
        q = (user_query or "").strip()
        # 提取 2+ 字中文或英文词片段
        tokens = [t for t in re.findall(r"[\u4e00-\u9fff]{2,}|[a-zA-Z]{3,}", q) if len(t) >= 2]
        picked: dict[str, list[dict[str, Any]]] = {}
        target_libs = ("scenes", "outfits", "poses", "lights", "styles", "hairs", "hooks", "cameras")
        rng = random.Random()
        for lib in target_libs:
            rows = [
                _parse_row(r)
                for r in con.execute(
                    "SELECT * FROM items WHERE lib=? AND state='active' AND nsfw<=?",
                    (lib, int(nsfw_cap)),
                ).fetchall()
            ]
            if not rows:
                continue
            scored = []
            for it in rows:
                hay = f"{it['name']} {it['text']} {' '.join(it['tags'])}"
                s = sum(2 if t in it["name"] else (1 if t in hay else 0) for t in tokens)
                if s > 0:
                    scored.append((s + (it["prio"] * 0.1), it))
            if scored:
                scored.sort(key=lambda x: x[0], reverse=True)
                chosen = [x[1] for x in scored[:per_lib]]
            else:
                # 兜底随机抽高优先或普通词条，给专家丰富画面选择
                hi = [r for r in rows if r["prio"] >= 8]
                pool = hi if len(hi) >= per_lib else rows
                chosen = rng.sample(pool, min(per_lib, len(pool)))
            picked[lib] = [{"id": x["id"], "name": x["name"], "text": x["text"]} for x in chosen]

        banned = [r["word"] for r in con.execute("SELECT word FROM banned_words").fetchall()]
        lines = []
        for lib, items in picked.items():
            label = LIB_LABELS.get(lib, lib)
            desc = "；".join(f"{it['name']}（{it['text'][:60]}）" if it["text"] else it["name"] for it in items)
            lines.append(f"- {label}: {desc}")
        if banned:
            lines.append(f"- 禁用词(绝对不要出现): {', '.join(banned)}")
        return {"picked": picked, "banned": banned, "context_text": "\n".join(lines)}
    finally:
        con.close()


# ---------------------------------------------------------------- 大典编译摇一摇（完整复用 compiler.py 规则）
def _load_lib(con: sqlite3.Connection, lib: str, nsfw_cap: int = 0) -> list[dict[str, Any]]:
    rows = con.execute(
        "SELECT * FROM items WHERE lib=? AND state='active' AND nsfw<=?",
        (lib, int(nsfw_cap)),
    ).fetchall()
    return [_parse_row(r) for r in rows]


def _scores(con: sqlite3.Connection) -> dict[tuple[str, int], float]:
    out: dict[tuple[str, int], float] = {}
    for r in con.execute("SELECT lib, item_id, alpha, beta FROM stats WHERE ctx='*'"):
        a, b = float(r["alpha"] or 2), float(r["beta"] or 2)
        out[(r["lib"], r["item_id"])] = a / (a + b)
    return out


def _pick_weighted(rng: random.Random, pool: list[dict[str, Any]], sc: dict[tuple[str, int], float]) -> dict[str, Any]:
    weights = []
    for it in pool:
        base = sc.get((it["lib"], it["id"]), 0.5)
        prio_boost = 1.0 + max(0, it.get("prio", 0)) * 0.25
        weights.append(max(0.05, math.exp(base) * prio_boost))
    return rng.choices(pool, weights=weights, k=1)[0]


def _framing_of(cam: dict[str, Any]) -> str:
    t = cam["text"]
    if any(k in t for k in ("特写", "脸部", "面部")):
        return "特写"
    if any(k in t for k in ("半身", "膝盖以上", "七分身", "腰部以上", "胸口以上")):
        return "半身"
    return "全身"


def _light_ok(light: dict[str, Any], scene: dict[str, Any]) -> bool:
    ctx = light["body"].get("ctx") or []
    if ctx:
        hay = "".join(scene["body"].get("props", [])) + scene["text"] + scene["name"]
        if not any(k in hay for k in ctx):
            return False
    props = "".join(scene["body"].get("props", []))
    have = set(scene["tags"])
    for keys, req in LIGHT_REQ:
        if any(k in light["text"] for k in keys) and not (set(req) & have):
            if not any(k in props for k in ("水", "雾", "汽", "霓虹", "火", "雪")):
                return False
    return True


def roll_prompt(
    main_scene: str | None = None,
    nsfw_cap: int = 0,
    dialect: str = "zh",
    style_hint: str | None = None,
    apply_clean: bool = True,
) -> dict[str, Any]:
    """一键从永乐大典按兼容规则编译一条完整生图提示词。"""
    con = _conn()
    try:
        sc = _scores(con)
        scenes = _load_lib(con, "scenes", 3)
        poses = _load_lib(con, "poses", nsfw_cap)
        outfits = _load_lib(con, "outfits", nsfw_cap)
        hairs = _load_lib(con, "hairs", 3)
        lights = _load_lib(con, "lights", 3)
        styles = _load_lib(con, "styles", 3)
        cameras = _load_lib(con, "cameras", 3)
        bodies = [b for b in _load_lib(con, "bodies", 3) if b.get("prio", 0) >= 9]
        figures = _load_lib(con, "figures", 3)
        hooks = [h for h in _load_lib(con, "hooks", nsfw_cap) if not any(v in h["text"] for v in POSE_VERBS)]
        banned_db = [r["word"] for r in con.execute("SELECT word FROM banned_words").fetchall()]

        rng = random.Random()

        # 1. Scene (main + sub)
        mains = [x for x in scenes if x["parent_id"] is None]
        if main_scene:
            matched_m = [x for x in mains if x["name"] == main_scene]
            main_it = matched_m[0] if matched_m else rng.choice(mains)
        else:
            main_it = _pick_weighted(rng, mains, sc)
        subs = [x for x in scenes if x["parent_id"] == main_it["id"]]
        sub_it = _pick_weighted(rng, subs, sc) if subs else main_it

        # 2. Pose (satisfied by scene tags)
        have = set(sub_it["tags"])
        pose_pool = [p for p in poses if set(p["needs"]) <= have] or poses
        if nsfw_cap >= 1:
            hi_pose = [p for p in pose_pool if p["nsfw"] >= 1]
            if hi_pose and rng.random() < 0.75:
                pose_pool = hi_pose
        pose = _pick_weighted(rng, pose_pool, sc)

        # 3. Outfit
        allow_fam = SCENE_OUTFIT.get(main_it["name"])
        fam = sub_it["body"].get("fam") or []
        outfit_pool = list(outfits)
        if allow_fam:
            outfit_pool = [o for o in outfit_pool if set(o["body"].get("fam", [])) & set(allow_fam)] or outfit_pool
        if fam:
            outfit_pool = [o for o in outfit_pool if set(o["body"].get("fam", [])) & set(fam)] or outfit_pool
        need_o = set(pose["body"].get("outfit_needs", []))
        if need_o:
            outfit_pool = [o for o in outfit_pool if need_o <= set(o["tags"])] or outfit_pool
        outfit = _pick_weighted(rng, outfit_pool, sc) if outfit_pool else None

        # 4. Hair / Light / Style / Camera / Hook
        hair = _pick_weighted(rng, hairs, sc)
        lt_tag = sub_it["body"].get("light", "out")
        lt_pool = [l for l in lights if lt_tag in l["tags"] and _light_ok(l, sub_it)] or [
            l for l in lights if _light_ok(l, sub_it)
        ] or lights
        light = _pick_weighted(rng, lt_pool, sc)

        if style_hint:
            st_pool = [s for s in styles if style_hint in s["name"] or style_hint in s["text"]] or styles
        else:
            pin_st = [s for s in styles if s.get("prio", 0) >= 9 and "脸" not in (s["name"] or "")]
            st_pool = pin_st if (pin_st and rng.random() < 0.8) else styles
        style = _pick_weighted(rng, st_pool, sc)

        sit = any(k in pose["text"] for k in ("坐", "躺", "跪", "趴", "卧", "蹲"))
        cam_pool = [c for c in cameras if _framing_of(c) != "特写"] or cameras
        if sit:
            cam_pool = [c for c in cam_pool if "俯" not in c["text"]] or cam_pool
        camera = _pick_weighted(rng, cam_pool, sc)

        hook_pool = [h for h in hooks if sub_it["name"] in h["tags"]] or [
            h for h in hooks if "*" in h["tags"]
        ] or hooks
        hook = _pick_weighted(rng, hook_pool, sc)

        pin_face = [x for x in styles if x.get("prio", 0) >= 9 and "脸" in (x["name"] or "")]
        fig = None
        if main_it["name"] in ("赛博朋克", "科幻", "蒸汽朋克") and figures:
            fp = [f for f in figures if main_it["name"] in f["tags"]] or figures
            fig = rng.choice(fp)

        age = rng.randint(20, 27)
        country = rng.choice(COUNTRIES)
        bodyline = rng.choice(bodies)["text"] if bodies else rng.choice(BODY_FALLBACK)

        if dialect == "en_tag":
            tags = ["masterpiece", "best quality", "1girl", "solo", EN_FRAME.get(_framing_of(camera), "full body")]
            tags.append(EN_LIGHT.get(sub_it["body"].get("light", "out"), "cinematic lighting"))
            tags.extend(["detailed face", "clean luminous skin", "delicate shading"])
            if nsfw_cap >= 2:
                tags.append("nsfw")
            prompt = ", ".join(dict.fromkeys(tags)) + f" -- ({main_it['name']} / {sub_it['name']} / {outfit['name'] if outfit else ''} / {pose['name']})"
        else:
            props = "、".join(sub_it["body"].get("props", [])[:5])
            segs = [f"竖版 9:16 {_framing_of(camera)}人像。{hook['text']}。"]
            segs.append(f"地点在{sub_it['text']}" + (f"，周围有{props}。" if props else "。"))
            who = f"，{fig['text']}" if fig else ""
            segs.append(f"画面主角是一位{age}岁{country}年轻女性{who}，{bodyline}，{hair['text']}。")
            if pin_face:
                segs.append(f"{pin_face[0]['text']}。")
            if outfit:
                segs.append(f"穿{outfit['text']}。")
            segs.append(f"{pose['text']}。")
            segs.append(f"{camera['text']}。")
            segs.append(f"{light['text']}。")
            segs.append(f"{style['text']}。")
            segs.append("画面干净明亮通透，解剖准确，手臂比例正常，手指数量正确，无文字无水印。")
            prompt = "".join(segs)

        if apply_clean:
            prompt, _ = beauty_clean(prompt)
            for bw in banned_db:
                if bw:
                    prompt = prompt.replace(bw, "")

        parts = {
            "main_scene": main_it["name"],
            "scene": sub_it["name"],
            "outfit": outfit["name"] if outfit else "",
            "pose": pose["name"],
            "hair": hair["name"],
            "light": light["name"],
            "style": style["name"],
            "camera": camera["name"],
            "hook": hook["name"],
        }
        return {
            "prompt": prompt,
            "nsfw": max(pose["nsfw"], outfit["nsfw"] if outfit else 0),
            "dialect": dialect,
            "parts": parts,
        }
    finally:
        con.close()
