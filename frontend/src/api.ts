export interface LLMModelItem {
  id: string;
  label?: string;
  vision?: boolean;
}

export interface LLMProvider {
  id: string;
  name: string;
  protocol: 'openai_chat' | 'openai_responses' | 'anthropic_messages' | 'gemini_native';
  base_url: string;
  api_key_masked: string;
  has_key: boolean;
  models: LLMModelItem[];
  default_model: string;
  supports_vision: boolean;
  extra_headers: Record<string, string>;
  system_prompt_override: string;
  enabled: boolean;
  sort_order: number;
}

export interface ImageModelItem {
  id: string;
  label?: string;
  resolutions?: string[];
  default_resolution?: string;
  max_ref_images?: number;
  max_ref_images_2k?: number;
  supports_nsfw?: boolean;
  nsfw_only?: boolean;
  supports_steps?: boolean;
  steps_range?: [number, number];
  default_steps?: number;
  supports_seed?: boolean;
  sizes?: string[];
  default_size?: string;
}

export interface ImageChannel {
  id: string;
  name: string;
  adapter: 'pipi' | 'xiadeng' | 'magius' | 'mengma' | 'openai_compat' | 'latent_moss';
  base_url: string;
  api_key_masked: string;
  has_key: boolean;
  models: ImageModelItem[];
  default_model: string;
  config: Record<string, any>;
  proxy_url: string;
  note: string;
  expires_at: string;
  enabled: boolean;
  sort_order: number;
}

export interface ChannelQuota {
  channel_id: string;
  supported: boolean;
  ok: boolean;
  status: 'ok' | 'unlimited' | 'low' | 'exhausted' | 'unauthorized' | 'unsupported' | 'error';
  label: string;
  detail: string;
  balance: number | null;
  unit: string;
  checked_at: string;
  extra?: Record<string, any>;
}

export interface OfficialSiteItem {
  id: string;
  name: string;
  url: string;
  domain: string;
  models: string[];
  summary: string;
  highlight: string;
}

/**
 * 官方生图站外链（严格按设定顺序排列）
 */
export const OFFICIAL_SITES: OfficialSiteItem[] = [
  {
    id: 'l0veyou',
    name: 'l0veyou生图',
    url: 'https://l0veyou.com/chat',
    domain: 'l0veyou.com',
    models: ['GPT Image 2 / 2.5', 'Gemini 2.5 Flash Image', 'Gemini 3 Pro Image', 'Grok'],
    summary: '对话式生图与多模态平台，支持 GPT Image 2 / 2.5（Flare / Full）、Gemini Image 系列与 Grok 生图，支持上传参考图、多画幅比例及视频生成。',
    highlight: '多模型对话生图 · 支持参考图',
  },
  {
    id: 'lupi',
    name: '噜皮生图',
    url: 'https://image.mlgb7.com/',
    domain: 'image.mlgb7.com',
    models: ['GPT-Image-2.5 / 2.6', 'Flare / Sunburst'],
    summary: '专注 GPT Image 系列的高清生图工作台，支持 GPT-Image-2.5 / 2.6（含 Flare、Sunburst 变体）、参考图编辑、画质档位与透明背景输出。',
    highlight: 'GPT-Image 专项 · 支持透明背景',
  },
  {
    id: 'pipi',
    name: '皮皮智绘',
    url: 'https://img.pipiwangcom.com/',
    domain: 'img.pipiwangcom.com',
    models: ['GPT (image-1)', 'Grok (image-2 1K/2K)', 'Grok NSFW'],
    summary: '支持 GPT（image-1）与 Grok（image-2，含 1K/2K 高清与 1K NSFW 纯文生图），支持多参考图精修，网页端另提供 1080P 视频生成。',
    highlight: 'GPT + Grok 双引擎 · 2K / NSFW',
  },
  {
    id: 'mengma',
    name: 'MengMa AI生图',
    url: 'https://mengmaai.pro/',
    domain: 'mengmaai.pro',
    models: ['gpt-image-2.6-flare', 'gpt-image-2.6 / sunburst', 'gpt-image-2.5 系列', 'gpt-image-2'],
    summary: '高并发 GPT-Image 全家桶工作台，覆盖 GPT-Image 2 / 2.5 / 2.6（标准、Flare、Sunburst 共 7 个模型），支持 1K/2K 文生图与图改图。',
    highlight: '7 款 GPT-Image 模型 · 每日签到',
  },
  {
    id: 'magius',
    name: 'Magius生图',
    url: 'https://img.magius-wing.me/playground',
    domain: 'img.magius-wing.me',
    models: ['GPT-Image-2.6'],
    summary: '主打 GPT-Image-2.6 公益创作台，支持文生图与 1–4 张参考图编辑，提供丰富预设/自定义比例与最高 4 路并发，每日签到可领积分。',
    highlight: 'GPT-Image-2.6 · 4 并发 · 签到领分',
  },
  {
    id: 'xiadeng',
    name: '虾登生图',
    url: 'https://ai01.teleapi.top/draw/',
    domain: 'ai01.teleapi.top',
    models: ['xiadeng-image-1 (最高 4K)'],
    summary: '公益免费不限量画站，提供 xiadeng-image-1 模型（支持最高 4K 画幅），内置智能提示词润色、11 种画风预设及上传参考图改图。',
    highlight: '公益免费不限量 · 4K · 智能润色',
  },
];

export function quotaBadgeClass(status?: ChannelQuota['status']): string {
  switch (status) {
    case 'unlimited':
      return 'bg-emerald-500/12 text-emerald-400 border-emerald-500/30';
    case 'ok':
      return 'bg-blue-500/12 text-blue-400 border-blue-500/30';
    case 'low':
      return 'bg-amber-500/12 text-amber-400 border-amber-500/30';
    case 'exhausted':
    case 'unauthorized':
    case 'error':
      return 'bg-rose-500/12 text-rose-400 border-rose-500/30';
    default:
      return 'bg-surface-2 text-muted border-line';
  }
}

export interface StorageUsage {
  used_bytes: number;
  used_mb: number;
  quota_mb: number;
  percent: number;
  file_count: number;
}

export interface SettingsBundle {
  settings: Record<string, string>;
  llm_providers: LLMProvider[];
  image_channels: ImageChannel[];
  storage: StorageUsage;
}

export interface GalleryItem {
  id: string;
  filename: string;
  thumb_filename: string;
  prompt: string;
  negative_prompt: string;
  channel_id: string;
  channel_name: string;
  model: string;
  size: string;
  resolution: string;
  nsfw: boolean;
  width: number;
  height: number;
  bytes: number;
  duration_ms: number;
  favorite: boolean;
  params: Record<string, any>;
  deleted_at: string | null;
  created_at: string;
  image_url: string;
  thumb_url: string;
}

export interface GenerationJob {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: string;
  channel_id: string;
  channel_name: string;
  model: string;
  prompt: string;
  params: Record<string, any>;
  result_ids: string[];
  results: GalleryItem[];
  error: string;
  duration_ms: number;
  created_at: string;
  updated_at: string;
}

export interface ReverseRecord {
  id: string;
  mode: 'full' | 'style';
  target_format: string;
  focus_note: string;
  llm_provider_id: string;
  llm_model: string;
  image_filename: string;
  image_w: number;
  image_h: number;
  anchors: string[];
  palette: string[];
  prompt: string;
  uncertain: string;
  created_at: string;
}

export interface DadianItem {
  id: number;
  lib: string;
  parent_id: number | null;
  name: string;
  text: string;
  tags: string[];
  needs: string[];
  nsfw: number;
  state: string;
  prio: number;
  hits: number;
}

export interface DadianSummary {
  total: number;
  banned_count: number;
  libs: { lib: string; label: string; count: number }[];
  main_scenes: { id: number; name: string }[];
}

export async function apiJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const j = await res.json();
      if (j?.detail) msg = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail);
    } catch {}
    throw new Error(msg);
  }
  return res.json();
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTime(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}
