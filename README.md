# 永乐画坊 · Yongle Studio

轻量级个人 AI 生图与提示词创作工作台，基于 **FastAPI + SQLite (WAL) + React + Tailwind CSS** 构建，专为低内存 Linux VPS（512 MB RAM 起）与 Cloudflare Tunnel / Zero Trust 私有部署场景优化。

## 核心功能

- **生图提示词专家对话**：支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Google Gemini Native 四种主流 LLM 协议，支持 SSE 流式输出、自动提取 `prompt` 卡片并一键填入生图台。
- **永乐大典词库与摇一摇**：内置结构化提示词库（场景、服饰、姿态、发型、光影、画风、镜头等），支持按尺度筛选、极速秒摇、AI 润色摇、禁词表与美感自动清洗。
- **反推工坊**：上传本地图片或选取画廊图片，支持「完整画面反推」与「独立视觉风格 + 色卡提取」，可一键拆词入库到永乐大典。
- **多渠道生图控制台**：
  - 支持多家生图协议适配器：`xiadeng`（自动过滤小图重出）、`pipi`（1K/2K + 参考图改图 + 超时任务恢复）、`magius`（防超时异步任务队列 + 1–4 参考图编辑）、`mengma`（严格锁定 1K 画质防误扣）、`latent_moss`（异步队列 + Worker 探活）、以及通用 `openai_compat`。
  - **实时余额/额度查询**：支持自动查询已开放余额接口的渠道积分或剩余次数，并在创作台与设置页实时展示。
  - 内存友好落盘：后台串行将成图转为高质量 WebP（默认 90%）与 420px 缩略图，支持画廊搜索、收藏、回收站、Remix 参数复用与磁盘配额监控。
- **官方画站直达导航**：内置常用官方生图站点外链及可用模型简介，方便随时跳转官方创作台。
- **扁平设置工作区**：单页内联管理 LLM 渠道、生图渠道、默认模型路由、代理配置、系统提示词与存储配额，零消耗探活一键测试。

## 目录结构

```text
yongle-studio/
├── backend/
│   ├── config.py        # 路径与环境变量配置
│   ├── dadian.py        # 永乐大典词库、禁词与摇一摇引擎
│   ├── db.py            # SQLite WAL 初始化与表结构
│   ├── image_gen.py     # 多渠道生图适配器、额度查询与 WebP 落盘
│   ├── llm_client.py    # 多协议 LLM 统一流式/非流式客户端
│   ├── main.py          # FastAPI 路由与静态 SPA 托管
│   ├── security.py      # Cloudflare Access 源站 JWT 校验中间件
│   └── requirements.txt
├── frontend/            # React + TypeScript + Vite + Tailwind CSS v4
├── .env.example         # 脱敏环境变量模板
└── README.md
```

## 本地开发

### 1. 启动后端

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt

export YONGLE_STUDIO_HOME="$PWD/.local-runtime"
export YONGLE_FRONTEND_DIST="$PWD/frontend/dist"
uvicorn backend.main:app --host 127.0.0.1 --port 8600 --reload
```

### 2. 构建 / 调试前端

```bash
cd frontend
pnpm install
pnpm dev      # 开发模式
pnpm build    # 生产构建，输出至 frontend/dist
```

## 低内存 VPS 部署建议

1. 在本地/开发机执行 `pnpm build` 预构建 `frontend/dist`，仅将 `backend/` 与 `frontend/dist/` 同步至目标服务器，避免在小内存机器上运行 Node 构建。
2. 后端以单 Worker 仅监听回环地址：`uvicorn backend.main:app --host 127.0.0.1 --port 8600 --workers 1`。
3. 配合 Cloudflare Tunnel 与 Cloudflare Access（Email OTP）暴露访问，并在 `secrets/cf-access.env` 中配置 `CF_ACCESS_TEAM_DOMAIN`、`CF_ACCESS_AUD` 与 `CF_OWNER_EMAIL` 开启源站 JWT 双重校验。
4. 所有 API Key 均在运行后的「设置」页面直接填写并保存在本地 SQLite 中，不写入仓库或 systemd unit 文件。

## License

MIT
