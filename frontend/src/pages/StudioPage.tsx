import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Sparkles, Dices, Send, Copy, Check, ArrowRight, Plus, Trash2,
  ImagePlus, X, Loader2, RefreshCw, AlertCircle, SlidersHorizontal,
  MessageSquare, Wand2, Maximize2, Wallet, ExternalLink, Compass, Star, ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import {
  apiJson, copyText, formatBytes, formatTime, OFFICIAL_SITES, quotaBadgeClass,
  ChannelQuota, DadianSummary, GalleryItem, GenerationJob, ImageChannel, LLMProvider,
} from '../api';


/**
 * 将任意尺寸表达式（"1024x1536" / "3:4" / "2160*3840" / "auto"）格式化为统一带括号说明：
 *   "1024×1536 (竖图 · 2:3 · 1K)"
 * 兜底策略：
 *  - 先解析 W×H（支持 x / × / * 分隔，或 W:H 比例）；
 *  - 无法解析成具体数字时回退到已知比例表估算像素；
 *  - 仍无法解析（如 auto / custom）则给出 "(自动比例 · 按原图跟随)" 的温和说明；
 *  - 任何异常都回退到原始尺寸字符串，绝不抛错。
 */
const COMMON_ASPECTS = [
  '21:9', '16:9', '3:2', '4:3', '5:4', '1:1', '4:5', '3:4', '2:3', '9:16',
];

const KNOWN_ASPECT_DIMS: Record<string, [number, number]> = {
  '9:16': [1080, 1920],
  '2:3': [1024, 1536],
  '3:4': [1024, 1365],
  '4:5': [1024, 1280],
  '1:1': [1024, 1024],
  '5:4': [1280, 1024],
  '4:3': [1365, 1024],
  '3:2': [1536, 1024],
  '16:9': [1792, 1024],
  '21:9': [2048, 878],
  '2:1': [2048, 1024],
};

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    [x, y] = [y, x % y];
  }
  return x || 1;
}

function formatDimensionLabel(raw: string): string {
  const s = (raw || '').trim();
  if (!s) return s;
  const low = s.toLowerCase().replace(/\s+/g, '');

  let w = 0;
  let h = 0;

  // 1) W x H / W×H / W*H
  const wh = low.match(/^(\d{3,5})(?:x|\*|×)(\d{3,5})$/);
  if (wh) {
    w = parseInt(wh[1], 10);
    h = parseInt(wh[2], 10);
  } else if (/^\d{1,2}:\d{1,2}$/.test(low)) {
    // 2) W:H 比例
    const [rw, rh] = low.split(':').map((n) => parseInt(n, 10));
    const known = KNOWN_ASPECT_DIMS[low];
    if (known) {
      [w, h] = known;
    } else if (rw > 0 && rh > 0) {
      const base = 1024;
      if (rw >= rh) {
        w = base;
        h = Math.round((base * rh) / rw);
      } else {
        h = base;
        w = Math.round((base * rw) / rh);
      }
    }
  }

  // 3) 无法解析（auto / custom 等）温和兜底
  if (w <= 0 || h <= 0) {
    if (low === 'auto' || low === 'custom') {
      return `${s} (自动比例 · 跟随原图)`;
    }
    return s;
  }

  const orientation = w === h ? '方图' : w > h ? '横图' : '竖图';
  const g = gcd(w, h);
  let rw = Math.round(w / g);
  let rh = Math.round(h / g);

  // 将非标准比例就近归一到常见摄影比例，避免出现 1365:1024 / 1088:1920 这种怪比
  if (!COMMON_ASPECTS.includes(`${rw}:${rh}`)) {
    const ratio = w / h;
    let best = `${rw}:${rh}`;
    let bestDiff = Infinity;
    for (const label of COMMON_ASPECTS) {
      const [cw, ch] = label.split(':').map((n) => parseInt(n, 10));
      const diff = Math.abs(ratio - cw / ch);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = label;
      }
    }
    [rw, rh] = best.split(':').map((n) => parseInt(n, 10));
  }

  // 按最长边估算档位：<=1500 -> 1K, <=2600 -> 2K, 其它 -> 4K
  const longSide = Math.max(w, h);
  const tier = longSide <= 1500 ? '1K' : longSide <= 2600 ? '2K' : '4K';

  return `${w}×${h} (${orientation} · ${rw}:${rh} · ${tier})`;
}

function formatDimensionOptions(sizes: string[]): { value: string; label: string }[] {
  return sizes.map((s) => ({ value: s, label: formatDimensionLabel(s) }));
}

export interface StudioPrefill {
  prompt?: string;
  negative_prompt?: string;
  channel_id?: string;
  model?: string;
  size?: string;
  resolution?: string;
  steps?: number;
  seed?: string;
  nsfw?: boolean;
  refGalleryItem?: GalleryItem | null;
  nonce: number;
}

interface PromptQCResult {
  level_before: 'high' | 'medium' | 'low';
  level_after: 'high' | 'medium' | 'low';
  fixed: boolean;
  findings_before?: Record<string, string[]>;
  findings_after?: Record<string, string[]>;
  summary: string;
}

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  meta?: {
    model?: string;
    prompt_card?: string;
    dadian?: Record<string, { id: number; name: string }[]>;
    qc?: PromptQCResult | null;
  };
}

interface Props {
  llmProviders: LLMProvider[];
  imageChannels: ImageChannel[];
  quotas: Record<string, ChannelQuota>;
  quotasLoading: boolean;
  onRefreshQuotas: () => void;
  settings: Record<string, string>;
  dadianSummary: DadianSummary | null;
  prefill: StudioPrefill | null;
  onJobSucceeded: () => void;
  onOpenGalleryItem: (item: GalleryItem) => void;
  onOpenSites: () => void;
  notify: (msg: string) => void;
}

export default function StudioPage({
  llmProviders,
  imageChannels,
  quotas,
  quotasLoading,
  onRefreshQuotas,
  settings,
  dadianSummary,
  prefill,
  onJobSucceeded,
  onOpenGalleryItem,
  onOpenSites,
  notify,
}: Props) {
  // Mobile segmented tab: chat | roll | generate
  const [mobileTab, setMobileTab] = useState<'chat' | 'roll' | 'generate'>('chat');

  // Flatten enabled LLM options
  const llmOptions = useMemo(() => {
    const list: { key: string; providerId: string; model: string; label: string }[] = [];
    for (const p of llmProviders) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        list.push({
          key: `${p.id}::${m.id}`,
          providerId: p.id,
          model: m.id,
          label: m.label ? `${m.label}` : `${p.name} · ${m.id}`,
        });
      }
    }
    return list;
  }, [llmProviders]);

  const [selectedLlmKey, setSelectedLlmKey] = useState<string>('');
  useEffect(() => {
    if (!selectedLlmKey && llmOptions.length > 0) {
      const def = settings.default_chat_llm_id;
      const found = llmOptions.find((x) => x.key === def) || llmOptions[0];
      setSelectedLlmKey(found.key);
    }
  }, [llmOptions, settings.default_chat_llm_id, selectedLlmKey]);

  const activeLlm = llmOptions.find((x) => x.key === selectedLlmKey) || llmOptions[0];

  // Conversations & chat state
  const [conversations, setConversations] = useState<{ id: string; title: string; updated_at: string }[]>([]);
  const [activeConvId, setActiveConvId] = useState<string>('');
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [useDadian, setUseDadian] = useState(true);
  const [chatNsfw, setChatNsfw] = useState(1);
  const [streaming, setStreaming] = useState(false);
  const [copiedId, setCopiedId] = useState<string>('');
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Dadian Roll state
  const [rollMainScene, setRollMainScene] = useState('');
  const [rollNsfw, setRollNsfw] = useState(0);
  const [rollDialect, setRollDialect] = useState<'zh' | 'en_tag'>('zh');
  const [rollLoading, setRollLoading] = useState(false);
  const [rollResult, setRollResult] = useState<{
    prompt: string;
    parts: Record<string, string>;
    nsfw: number;
    polished_by?: string;
    qc?: PromptQCResult | null;
  } | null>(null);
  const [showRollDrawer, setShowRollDrawer] = useState(false);
  const [qcRunning, setQcRunning] = useState(false);
  const [manualQcInfo, setManualQcInfo] = useState<PromptQCResult | null>(null);

  // Generation state
  const enabledChannels = useMemo(() => imageChannels.filter((c) => c.enabled), [imageChannels]);
  const [channelId, setChannelId] = useState('');
  const [modelId, setModelId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [size, setSize] = useState('1024x1536');
  const [resolution, setResolution] = useState('1k');
  const [countN, setCountN] = useState(1);
  const [steps, setSteps] = useState<number>(4);
  const [seed, setSeed] = useState<string>('');
  const [nsfw, setNsfw] = useState(false);
  const [filterSmall, setFilterSmall] = useState(true);
  const [refFiles, setRefFiles] = useState<{ id: string; file: File; preview: string }[]>([]);
  const [refGalleryItems, setRefGalleryItems] = useState<GalleryItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [jobs, setJobs] = useState<GenerationJob[]>([]);
  const [pendingJobIds, setPendingJobIds] = useState<string[]>([]);
  const [transientErrors, setTransientErrors] = useState<
    { id: string; title: string; message: string }[]
  >([]);

  const activeChannel = enabledChannels.find((c) => c.id === channelId) || enabledChannels[0];
  const activeModelObj = useMemo(() => {
    if (!activeChannel) return null;
    return activeChannel.models.find((m) => m.id === modelId) || activeChannel.models[0] || null;
  }, [activeChannel, modelId]);

  useEffect(() => {
    if (!channelId && enabledChannels.length > 0) {
      const prefCid = settings.default_image_channel_id;
      const prefModel = settings.default_image_model;
      const ch = enabledChannels.find((c) => c.id === prefCid) || enabledChannels[0];
      setChannelId(ch.id);
      const m =
        ch.models.find((x) => x.id === prefModel) ||
        ch.models.find((x) => x.id === ch.default_model) ||
        ch.models[0];
      if (m) {
        setModelId(m.id);
        setSize(m.default_size || m.sizes?.[0] || '1024x1536');
        setResolution(m.default_resolution || m.resolutions?.[0] || '1k');
        if (m.nsfw_only) setNsfw(true);
        else if (!m.supports_nsfw) setNsfw(false);
        const maxN = ch.config?.max_n || 4;
        setCountN((prev) => (prev > maxN ? maxN : prev));
      }
    }
  }, [enabledChannels, channelId, settings.default_image_channel_id, settings.default_image_model]);

  // Sync valid defaults when model changes
  const handleSelectChannel = (newCid: string) => {
    setChannelId(newCid);
    const ch = enabledChannels.find((c) => c.id === newCid);
    if (!ch) return;
    const m = ch.models.find((x) => x.id === ch.default_model) || ch.models[0];
    if (m) applyModelConstraints(ch, m);
  };

  const applyModelConstraints = (ch: ImageChannel, m: any) => {
    setModelId(m.id);
    if (m.sizes && m.sizes.length && !m.sizes.includes(size)) {
      setSize(m.default_size || m.sizes[0]);
    }
    const defRes = m.default_resolution || m.resolutions?.[0] || '1k';
    setResolution(defRes);
    if (m.default_steps) setSteps(m.default_steps);
    if (!m.supports_seed) setSeed('');
    if (m.nsfw_only) {
      setNsfw(true);
      clearRefs();
    } else if (!m.supports_nsfw) {
      setNsfw(false);
    }
    const maxN = ch.config?.max_n || 4;
    if (countN > maxN) setCountN(maxN);
    const maxRefs = m.max_ref_images ?? 0;
    if (maxRefs === 0) clearRefs();
  };

  const clearRefs = () => {
    refFiles.forEach((f) => URL.revokeObjectURL(f.preview));
    setRefFiles([]);
    setRefGalleryItems([]);
  };

  // Handle prefill from Reverse / Gallery / Dadian
  useEffect(() => {
    if (!prefill) return;
    if (prefill.prompt !== undefined) setPrompt(prefill.prompt);
    if (prefill.negative_prompt !== undefined) setNegativePrompt(prefill.negative_prompt);
    if (prefill.channel_id) {
      const ch = enabledChannels.find((c) => c.id === prefill.channel_id);
      if (ch) {
        setChannelId(ch.id);
        const m = ch.models.find((x) => x.id === prefill.model) || ch.models[0];
        if (m) setModelId(m.id);
      }
    }
    if (prefill.size) setSize(prefill.size);
    if (prefill.resolution) setResolution(prefill.resolution);
    if (prefill.steps !== undefined) setSteps(prefill.steps);
    if (prefill.seed !== undefined) setSeed(prefill.seed);
    if (prefill.nsfw !== undefined) setNsfw(prefill.nsfw);
    if (prefill.refGalleryItem) {
      // 如果当前渠道不支持参考图，自动切到支持改图的渠道（皮皮 / Magius / MengMa）
      const curCh = enabledChannels.find((c) => c.id === channelId);
      const curSupportsRef = curCh?.models.some((m) => (m.max_ref_images || 0) > 0);
      const refCh = curSupportsRef
        ? curCh
        : enabledChannels.find((c) => c.adapter === 'pipi' || c.adapter === 'magius' || c.adapter === 'mengma');
      if (refCh) {
        setChannelId(refCh.id);
        const curM = refCh.models.find((m) => m.id === modelId && (m.max_ref_images || 0) > 0) || refCh.models[0];
        if (curM) {
          setModelId(curM.id);
          setNsfw(false);
        }
      }
      setRefGalleryItems((prev) =>
        prev.some((x) => x.id === prefill.refGalleryItem!.id) ? prev : [...prev, prefill.refGalleryItem!].slice(0, 4)
      );
    }
    setMobileTab('generate');
  }, [prefill]);

  // Load conversations & recent jobs
  const loadConversations = async () => {
    try {
      const r = await apiJson<{ items: any[] }>('/api/conversations');
      setConversations(r.items);
    } catch {}
  };

  const loadJobs = async () => {
    try {
      const r = await apiJson<{ items: GenerationJob[] }>('/api/jobs?limit=10');
      setJobs((r.items || []).filter((j) => j.status !== 'failed'));
    } catch {}
  };

  useEffect(() => {
    loadConversations();
    loadJobs();
  }, []);

  // Poll running jobs every 2.5s & consume one-time failure errors without persisting them into job history
  useEffect(() => {
    const hasActive =
      jobs.some((j) => j.status === 'queued' || j.status === 'running') ||
      pendingJobIds.length > 0;
    if (!hasActive) return;
    const t = setInterval(async () => {
      try {
        const r = await apiJson<{ items: GenerationJob[] }>('/api/jobs?limit=10');
        const visibleItems = (r.items || []).filter((j) => j.status !== 'failed');
        const prevActive = new Set(
          jobs.filter((j) => j.status === 'queued' || j.status === 'running').map((j) => j.id)
        );
        const justFinished = visibleItems.some(
          (j) => prevActive.has(j.id) && j.status === 'succeeded'
        );
        setJobs(visibleItems);
        if (justFinished) {
          onJobSucceeded();
          notify('图片生成完成，已自动存入画廊');
        }

        // Check tracked pending job IDs for completion or one-time failure
        if (pendingJobIds.length > 0) {
          const stillPending: string[] = [];
          let newlySucceeded = false;
          for (const pid of pendingJobIds) {
            const listed = visibleItems.find((j) => j.id === pid);
            if (listed) {
              if (listed.status === 'queued' || listed.status === 'running') {
                stillPending.push(pid);
              } else if (listed.status === 'succeeded' && !justFinished) {
                newlySucceeded = true;
              }
              continue;
            }
            // Not in visible list -> may have failed; fetch once and consume failed record
            try {
              const detail = await apiJson<GenerationJob>(
                `/api/jobs/${pid}?consume_failed=true`
              );
              if (detail.status === 'failed') {
                const msg = detail.error || '生成失败';
                setTransientErrors((prev) => [
                  {
                    id: `${pid}_${Date.now()}`,
                    title: `${detail.channel_name} · ${detail.model}`,
                    message: msg,
                  },
                  ...prev.slice(0, 2),
                ]);
                notify(`生图失败：${msg.slice(0, 60)}`);
              } else if (detail.status === 'queued' || detail.status === 'running') {
                stillPending.push(pid);
              } else if (detail.status === 'succeeded' && !justFinished) {
                newlySucceeded = true;
              }
            } catch {
              // 404 means already consumed/deleted
            }
          }
          setPendingJobIds(stillPending);
          if (newlySucceeded) {
            onJobSucceeded();
            notify('图片生成完成，已自动存入画廊');
          }
        }
      } catch {}
    }, 2500);
    return () => clearInterval(t);
  }, [jobs, pendingJobIds, onJobSucceeded, notify]);

  const openConversation = async (cid: string) => {
    setActiveConvId(cid);
    if (!cid) {
      setMessages([]);
      return;
    }
    try {
      const r = await apiJson<{ items: ChatMsg[] }>(`/api/conversations/${cid}/messages`);
      setMessages(r.items);
    } catch (e: any) {
      notify(e.message);
    }
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  // Send chat message (SSE)
  const sendChat = async (overrideText?: string) => {
    const text = (overrideText ?? chatInput).trim();
    if (!text || streaming) return;
    if (!activeLlm) {
      notify('请先在设置页启用至少一个 LLM 模型');
      return;
    }
    if (!overrideText) setChatInput('');
    const userMsg: ChatMsg = { id: `u_${Date.now()}`, role: 'user', content: text };
    const aiTempId = `a_${Date.now()}`;
    setMessages((prev) => [...prev, userMsg, { id: aiTempId, role: 'assistant', content: '' }]);
    setStreaming(true);

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversation_id: activeConvId || null,
          message: text,
          llm_provider_id: activeLlm.providerId,
          llm_model: activeLlm.model,
          use_dadian: useDadian,
          nsfw_cap: chatNsfw,
        }),
      });
      if (!res.ok || !res.body) {
        throw new Error(`对话请求失败 (${res.status})`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let acc = '';
      let metaDadian: any = {};

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          try {
            const ev = JSON.parse(line.slice(5).trim());
            if (ev.type === 'meta') {
              if (!activeConvId && ev.conversation_id) {
                setActiveConvId(ev.conversation_id);
                loadConversations();
              }
              metaDadian = ev.dadian || {};
            } else if (ev.type === 'delta') {
              acc += ev.text || '';
              setMessages((prev) =>
                prev.map((m) => (m.id === aiTempId ? { ...m, content: acc, meta: { ...m.meta, dadian: metaDadian } } : m))
              );
            } else if (ev.type === 'done') {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === aiTempId
                    ? {
                        ...m,
                        content: ev.full_text || acc,
                        meta: {
                          model: activeLlm.model,
                          prompt_card: ev.prompt_card,
                          dadian: metaDadian,
                          qc: ev.qc || null,
                        },
                      }
                    : m
                )
              );
            } else if (ev.type === 'error') {
              throw new Error(ev.error || '生成中断');
            }
          } catch (err: any) {
            if (err?.message && !String(err.message).includes('JSON')) throw err;
          }
        }
      }
    } catch (e: any) {
      setMessages((prev) =>
        prev.map((m) => (m.id === aiTempId ? { ...m, content: `请求失败：${e.message}` } : m))
      );
      notify(e.message);
    } finally {
      setStreaming(false);
    }
  };

  // Dadian Roll (instant or AI polished)
  const doRoll = async (aiPolish: boolean) => {
    setRollLoading(true);
    try {
      const r = await apiJson<any>('/api/dadian/roll', {
        method: 'POST',
        body: JSON.stringify({
          main_scene: rollMainScene || null,
          nsfw_cap: rollNsfw,
          dialect: rollDialect,
          ai_polish: aiPolish,
          llm_provider_id: activeLlm?.providerId,
          llm_model: activeLlm?.model,
        }),
      });
      setRollResult(r);
      setShowRollDrawer(true);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setRollLoading(false);
    }
  };

  const applyPromptToGenerate = (text: string, qc?: PromptQCResult | null) => {
    setPrompt(text);
    setManualQcInfo(qc || null);
    setMobileTab('generate');
    notify(qc?.fixed ? '已填入质检修复后的提示词' : '已填入生图提示词');
  };

  const runManualPromptQc = async () => {
    if (!prompt.trim() || qcRunning) return;
    setQcRunning(true);
    try {
      const r = await apiJson<PromptQCResult & { prompt: string }>('/api/prompt/qc', {
        method: 'POST',
        body: JSON.stringify({ prompt: prompt.trim(), auto_fix: true }),
      });
      setPrompt(r.prompt);
      setManualQcInfo(r);
      notify(r.fixed ? '已完成提示词质检并自动修复' : '提示词质检通过（低风险）');
    } catch (e: any) {
      notify(e.message);
    } finally {
      setQcRunning(false);
    }
  };

  // Reference image capacity calculation
  const maxRefAllowed = useMemo(() => {
    if (!activeModelObj) return 0;
    if (nsfw && activeChannel?.adapter === 'pipi') return 0;
    if (resolution === '2k' && activeModelObj.max_ref_images_2k !== undefined) {
      return activeModelObj.max_ref_images_2k;
    }
    return activeModelObj.max_ref_images || 0;
  }, [activeModelObj, nsfw, resolution, activeChannel]);

  const totalRefs = refFiles.length + refGalleryItems.length;

  const handleAddRefFiles = (fileList: FileList | null) => {
    if (!fileList || maxRefAllowed <= 0) return;
    const remain = maxRefAllowed - totalRefs;
    if (remain <= 0) {
      notify(`当前模型最多支持 ${maxRefAllowed} 张参考图`);
      return;
    }
    const picked = Array.from(fileList).slice(0, remain).map((f) => ({
      id: `rf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      file: f,
      preview: URL.createObjectURL(f),
    }));
    setRefFiles((prev) => [...prev, ...picked]);
  };

  const submitGenerate = async () => {
    if (!activeChannel || !activeModelObj) {
      notify('请先在设置页启用生图渠道');
      return;
    }
    if (!prompt.trim()) {
      notify('请先填写或生成提示词');
      return;
    }
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('channel_id', activeChannel.id);
      fd.append('model', activeModelObj.id);
      fd.append('prompt', prompt.trim());
      fd.append('negative_prompt', negativePrompt.trim());
      fd.append('size', size);
      fd.append('resolution', resolution);
      fd.append('n', String(countN));
      if (activeChannel.adapter === 'latent_moss' || activeModelObj.supports_steps) {
        fd.append('steps', String(steps));
      }
      if ((activeChannel.adapter === 'latent_moss' || activeModelObj.supports_seed) && seed.trim()) {
        fd.append('seed', seed.trim());
      }
      fd.append('nsfw', String(nsfw));
      fd.append('filter_small', String(filterSmall));
      fd.append('response_format', activeChannel.config?.response_format || 'url');
      fd.append('gallery_ref_ids', JSON.stringify(refGalleryItems.map((g) => g.id)));
      for (const rf of refFiles) {
        fd.append('files', rf.file);
      }
      const res = await apiJson<{ job_id: string }>('/api/generate', { method: 'POST', body: fd });
      if (res?.job_id) {
        setPendingJobIds((prev) => (prev.includes(res.job_id) ? prev : [...prev, res.job_id]));
      }
      notify('已提交生图任务，完成后将自动存入画廊');
      await loadJobs();
    } catch (e: any) {
      setTransientErrors((prev) => [
        {
          id: `err_${Date.now()}`,
          title: `${activeChannel.name} · ${activeModelObj.id}`,
          message: e.message || '提交生图失败',
        },
        ...prev.slice(0, 2),
      ]);
      notify(e.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    await copyText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(''), 1500);
    notify('已复制到剪贴板');
  };

  // Render Dadian Roll Panel (reused in PC drawer & mobile Roll tab)
  const renderRollPanel = () => (
    <div className="bg-surface-2/80 border border-line rounded-xl p-3 space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={rollMainScene}
          onChange={(e) => setRollMainScene(e.target.value)}
          className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-blue-500"
        >
          <option value="">主场景：全大典随机</option>
          {(dadianSummary?.main_scenes || []).map((s) => (
            <option key={s.id} value={s.name}>{s.name}</option>
          ))}
        </select>

        <select
          value={rollNsfw}
          onChange={(e) => setRollNsfw(Number(e.target.value))}
          className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-blue-500"
        >
          <option value={0}>尺度：R0 日常</option>
          <option value={1}>尺度：R1 暧昧</option>
          <option value={2}>尺度：R2 露骨</option>
          <option value={3}>尺度：R3 全开</option>
        </select>

        <select
          value={rollDialect}
          onChange={(e) => setRollDialect(e.target.value as 'zh' | 'en_tag')}
          className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:border-blue-500"
        >
          <option value="zh">中文自然语言</option>
          <option value="en_tag">Danbooru 英文 Tag</option>
        </select>

        <div className="flex gap-1.5 ml-auto">
          <button
            onClick={() => doRoll(false)}
            disabled={rollLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-surface border border-line hover:border-blue-500/60 transition cursor-pointer disabled:opacity-50"
          >
            <Dices className="w-3.5 h-3.5 text-blue-500" />
            极速秒摇
          </button>
          <button
            onClick={() => doRoll(true)}
            disabled={rollLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 transition cursor-pointer disabled:opacity-50"
          >
            {rollLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
            AI 润色摇
          </button>
        </div>
      </div>

      {rollResult && (
        <div className="bg-surface border border-line rounded-lg p-3 space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(rollResult.parts || {})
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <span key={k} className="text-[11px] px-2 py-0.5 rounded-md bg-surface-2 text-muted border border-line">
                  {v}
                </span>
              ))}
            {rollResult.polished_by && (
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-blue-500/15 text-blue-400">
                {rollResult.polished_by} 润色
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed text-primary whitespace-pre-wrap">{rollResult.prompt}</p>
          {rollResult.qc && (
            <div
              className={`text-[11px] px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 ${
                rollResult.qc.level_after === 'low'
                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
                  : 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="leading-snug">{rollResult.qc.summary}</span>
            </div>
          )}
          <div className="flex gap-2 pt-1">
            <button
              onClick={() => applyPromptToGenerate(rollResult.prompt, rollResult.qc)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
            >
              填入生图 <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => handleCopy('roll', rollResult.prompt)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs bg-surface-2 border border-line text-muted hover:text-primary cursor-pointer"
            >
              {copiedId === 'roll' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              复制
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="h-full flex flex-col">
      {/* Mobile segmented switcher */}
      <div className="lg:hidden px-3 pt-2.5 pb-1.5">
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-surface-2 border border-line">
          {[
            { id: 'chat', label: '专家写词', icon: MessageSquare },
            { id: 'roll', label: '大典摇一摇', icon: Dices },
            { id: 'generate', label: '生图台', icon: Sparkles },
          ].map((t) => {
            const Icon = t.icon;
            const on = mobileTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setMobileTab(t.id as any)}
                className={`flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium transition ${
                  on ? 'bg-surface text-primary shadow-sm' : 'text-muted'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main split container */}
      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12">
        {/* LEFT COLUMN: Expert Chat + Dadian Roll */}
        <section
          className={`lg:col-span-6 lg:border-r border-line flex flex-col min-h-0 ${
            mobileTab === 'generate' ? 'hidden lg:flex' : 'flex flex-1'
          }`}
        >
          {/* Top toolbar */}
          <div className="px-3.5 py-2.5 border-b border-line flex items-center gap-1.5 bg-surface/60">
            <select
              value={selectedLlmKey}
              onChange={(e) => setSelectedLlmKey(e.target.value)}
              className="flex-1 min-w-0 bg-surface-2 border border-line rounded-lg px-2.5 py-2 text-xs font-medium truncate focus:outline-none focus:border-blue-500"
            >
              {llmOptions.map((o) => (
                <option key={o.key} value={o.key}>{o.label}</option>
              ))}
              {llmOptions.length === 0 && <option value="">请先在设置页配置 LLM</option>}
            </select>

            <select
              value={activeConvId}
              onChange={(e) => openConversation(e.target.value)}
              className="w-28 sm:w-36 shrink-0 bg-surface-2 border border-line rounded-lg px-2 py-2 text-xs text-muted truncate focus:outline-none"
            >
              <option value="">新对话</option>
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>{c.title}</option>
              ))}
            </select>

            <button
              onClick={() => openConversation('')}
              title="新建对话"
              className="h-8 w-8 shrink-0 flex items-center justify-center rounded-lg bg-surface-2 border border-line text-muted hover:text-primary cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>

            <button
              onClick={() => setShowRollDrawer((v) => !v)}
              className={`hidden lg:inline-flex shrink-0 items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium border transition cursor-pointer ${
                showRollDrawer
                  ? 'bg-blue-500/15 border-blue-500/40 text-blue-400'
                  : 'bg-surface-2 border-line text-muted hover:text-primary'
              }`}
            >
              <Dices className="w-3.5 h-3.5" />
              大典摇一摇
            </button>
          </div>

          {/* Mobile Roll dedicated tab OR Desktop collapsible drawer */}
          {mobileTab === 'roll' ? (
            <div className="p-4 overflow-y-auto space-y-3 flex-1">
              <div className="text-xs text-muted">
                无需提需求，直接按「永乐大典」2,068 条结构化素材的兼容规则随机抽取一套高画面感提示词：
              </div>
              {renderRollPanel()}
            </div>
          ) : (
            <>
              {showRollDrawer && <div className="hidden lg:block px-4 pt-3">{renderRollPanel()}</div>}

              {/* Chat messages */}
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                {messages.length === 0 && (
                  <div className="py-8 text-center space-y-4">
                    <div className="w-11 h-11 mx-auto rounded-2xl bg-blue-500/12 border border-blue-500/25 flex items-center justify-center text-blue-500">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div className="space-y-1">
                      <h2 className="text-sm font-semibold">生图提示词专家</h2>
                      <p className="text-xs text-muted max-w-sm mx-auto">
                        告诉我你想画的主题、氛围或人物；开启「引用大典」后会自动融合永乐大典语料库，也可以直接摇一段随机灵感。
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2 max-w-md mx-auto">
                      {[
                        '不提需求，结合永乐大典直接给我随机一段绝美画面提示词',
                        '写一段赛博雨夜古风混搭人像，通透半写实光影',
                        '写一段仙侠云海悬崖古亭人物全身像，适合 9:16 竖屏',
                      ].map((q) => (
                        <button
                          key={q}
                          onClick={() => sendChat(q)}
                          className="text-left text-xs px-3 py-2 rounded-xl bg-surface border border-line hover:border-blue-500/50 text-muted hover:text-primary transition cursor-pointer"
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((m) => (
                  <div key={m.id} className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                        m.role === 'user'
                          ? 'bg-blue-600 text-white'
                          : 'bg-surface border border-line text-primary'
                      }`}
                    >
                      {m.role === 'assistant' && m.meta?.dadian && Object.keys(m.meta.dadian).length > 0 && (
                        <div className="flex flex-wrap gap-1 mb-2 pb-1.5 border-b border-line">
                          <span className="text-[10px] text-muted mr-1">已参考大典:</span>
                          {Object.values(m.meta.dadian)
                            .flat()
                            .slice(0, 6)
                            .map((it, idx) => (
                              <span key={idx} className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-muted">
                                {it.name}
                              </span>
                            ))}
                        </div>
                      )}
                      {m.content || (streaming ? '正在构思画面...' : '')}

                      {m.role === 'assistant' && m.meta?.prompt_card && (
                        <div className="mt-2.5 p-2.5 rounded-xl bg-surface-2 border border-blue-500/30 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-medium text-blue-400">
                            <span className="inline-flex items-center gap-1.5">
                              <span>已提取最终 Prompt</span>
                              {m.meta.qc && (
                                <span
                                  title={m.meta.qc.summary}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] border ${
                                    m.meta.qc.level_after === 'low'
                                      ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                                      : 'bg-amber-500/12 border-amber-500/30 text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  <ShieldCheck className="w-3 h-3" />
                                  {m.meta.qc.fixed ? '已质检修复' : '质检通过'}
                                </span>
                              )}
                            </span>
                            <span>{m.meta.model}</span>
                          </div>
                          {m.meta.qc && (
                            <div className="text-[10.5px] text-muted leading-snug">
                              {m.meta.qc.summary}
                            </div>
                          )}
                          <p className="text-xs text-primary">{m.meta.prompt_card}</p>
                          <div className="flex flex-wrap gap-2">
                            <button
                              onClick={() => applyPromptToGenerate(m.meta!.prompt_card!, m.meta?.qc)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
                            >
                              一键填入生图 <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleCopy(m.id, m.meta!.prompt_card!)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs bg-surface border border-line text-muted hover:text-primary cursor-pointer"
                            >
                              {copiedId === m.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                              复制
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                <div ref={chatEndRef} />
              </div>

              {/* Chat input bar */}
              <div className="p-3 border-t border-line bg-surface/70 space-y-2">
                <div className="flex items-center gap-2 text-[11px] text-muted">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useDadian}
                      onChange={(e) => setUseDadian(e.target.checked)}
                      className="rounded accent-blue-600"
                    />
                    自动引用永乐大典
                  </label>
                  <select
                    value={chatNsfw}
                    onChange={(e) => setChatNsfw(Number(e.target.value))}
                    className="bg-surface-2 border border-line rounded px-2 py-0.5 text-[11px]"
                  >
                    <option value={0}>语料尺度 R0</option>
                    <option value={1}>语料尺度 R0-1</option>
                    <option value={2}>语料尺度 R0-2</option>
                    <option value={3}>语料尺度 R0-3</option>
                  </select>
                  <button
                    onClick={() => sendChat('不提具体需求，请结合永乐大典直接为我随机创作一段极具画面感的生图提示词')}
                    disabled={streaming}
                    className="ml-auto text-blue-500 hover:underline cursor-pointer disabled:opacity-50"
                  >
                    🎲 让专家随机一段
                  </button>
                </div>
                <div className="flex gap-2 items-end">
                  <textarea
                    rows={2}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        sendChat();
                      }
                    }}
                    placeholder="跟提示词专家聊你想画的画面，Enter 发送，Shift+Enter 换行..."
                    className="flex-1 resize-none bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-blue-500"
                  />
                  <button
                    onClick={() => sendChat()}
                    disabled={streaming || !chatInput.trim()}
                    className="h-10 px-4 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {streaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    <span className="hidden sm:inline">发送</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {/* RIGHT COLUMN: Image Generation Console + Live Output */}
        <section
          className={`lg:col-span-6 flex flex-col min-h-0 overflow-y-auto p-4 space-y-4 ${
            mobileTab === 'generate' ? 'flex flex-1' : 'hidden lg:flex'
          }`}
        >
          {/* Channel & Model Selector */}
          <div className="bg-surface border border-line rounded-2xl p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <SlidersHorizontal className="w-4 h-4 text-blue-500" />
                生图控制台
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeChannel && quotas[activeChannel.id] && (
                  <span
                    title={quotas[activeChannel.id].detail || quotas[activeChannel.id].label}
                    className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border font-medium ${quotaBadgeClass(quotas[activeChannel.id].status)}`}
                  >
                    <Wallet className="w-3 h-3" />
                    {quotas[activeChannel.id].label}
                  </span>
                )}
                <button
                  onClick={onRefreshQuotas}
                  disabled={quotasLoading}
                  title="刷新各渠道余额/额度"
                  className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-surface-2 border border-line text-muted hover:text-primary cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${quotasLoading ? 'animate-spin' : ''}`} />
                  查额
                </button>
                {activeChannel?.expires_at && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-400 border border-amber-500/25">
                    到期: {activeChannel.expires_at.slice(0, 16).replace('T', ' ')}
                  </span>
                )}
              </div>
            </div>

            {/* Quick channel pills with live quota badges */}
            {enabledChannels.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {enabledChannels.map((c) => {
                  const active = c.id === activeChannel?.id;
                  const q = quotas[c.id];
                  const shortQuota = q
                    ? q.status === 'unlimited'
                      ? '不限量'
                      : q.balance !== null && q.balance !== undefined
                      ? `${q.balance}${q.unit}`
                      : q.status === 'unauthorized'
                      ? '失效'
                      : ''
                    : '';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleSelectChannel(c.id)}
                      title={q?.detail || c.note || c.name}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] border transition cursor-pointer ${
                        active
                          ? 'bg-blue-600 text-white border-blue-500 font-medium shadow-sm'
                          : 'bg-surface-2 border-line text-muted hover:text-primary hover:border-blue-500/40'
                      }`}
                    >
                      <span>{c.name}</span>
                      {shortQuota && (
                        <span
                          className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                            active
                              ? 'bg-white/20 text-white'
                              : q?.status === 'unlimited'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : q?.status === 'exhausted' || q?.status === 'unauthorized'
                              ? 'bg-rose-500/15 text-rose-400'
                              : q?.status === 'low'
                              ? 'bg-amber-500/15 text-amber-400'
                              : 'bg-blue-500/12 text-blue-400'
                          }`}
                        >
                          {shortQuota}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-muted mb-1">生图渠道</label>
                <select
                  value={activeChannel?.id || ''}
                  onChange={(e) => handleSelectChannel(e.target.value)}
                  className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs font-medium focus:outline-none focus:border-blue-500"
                >
                  {enabledChannels.map((c) => {
                    const q = quotas[c.id];
                    const suffix =
                      q && q.status === 'unlimited'
                        ? '（不限量）'
                        : q && q.balance !== null && q.balance !== undefined
                        ? `（余 ${q.balance}${q.unit}）`
                        : '';
                    return (
                      <option key={c.id} value={c.id}>{c.name}{suffix}</option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">生图模型</label>
                <select
                  value={activeModelObj?.id || ''}
                  onChange={(e) => {
                    const m = activeChannel?.models.find((x) => x.id === e.target.value);
                    if (activeChannel && m) applyModelConstraints(activeChannel, m);
                  }}
                  className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs font-medium focus:outline-none focus:border-blue-500"
                >
                  {(activeChannel?.models || []).map((m) => (
                    <option key={m.id} value={m.id}>{m.label || m.id}</option>
                  ))}
                </select>
              </div>
            </div>

            {/* Dynamic Parameters Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-muted mb-1">尺寸 / 比例</label>
                <select
                  value={size}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSize(val);
                    if (activeChannel?.adapter === 'latent_moss') {
                      if (val === '1024x1024') setResolution('square');
                      else if (val === '1536x928') setResolution('landscape');
                      else setResolution('portrait');
                    }
                  }}
                  className="w-full bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-blue-500"
                >
                  {formatDimensionOptions(
                    activeModelObj?.sizes || ['1024x1536', '1536x1024', '1024x1024']
                  ).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {activeModelObj?.resolutions &&
                activeModelObj.resolutions.length > 1 &&
                activeChannel?.adapter !== 'latent_moss' && (
                  <div>
                    <label className="block text-[11px] text-muted mb-1">清晰度</label>
                    <select
                      value={resolution}
                      onChange={(e) => {
                        const val = e.target.value;
                        setResolution(val);
                        if (val === '2k' && nsfw) setNsfw(false);
                      }}
                      disabled={nsfw && activeChannel?.adapter === 'pipi'}
                      className="w-full bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-blue-500 disabled:opacity-50"
                    >
                      {activeModelObj.resolutions.map((r) => (
                        <option key={r} value={r}>{r.toUpperCase()}</option>
                      ))}
                    </select>
                  </div>
                )}

              {(activeChannel?.adapter === 'latent_moss' || activeModelObj?.supports_steps) && (
                <div>
                  <label className="block text-[11px] text-muted mb-1">采样步数（4–8）</label>
                  <select
                    value={steps}
                    onChange={(e) => setSteps(Number(e.target.value))}
                    className="w-full bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-blue-500"
                  >
                    {[4, 5, 6, 7, 8].map((st) => (
                      <option key={st} value={st}>{st} 步{st === 4 ? '（默认最快）' : ''}</option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-[11px] text-muted mb-1">
                  生成张数（1–{activeChannel?.config?.max_n || 4}）
                </label>
                <select
                  value={countN}
                  onChange={(e) => setCountN(Number(e.target.value))}
                  className="w-full bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-blue-500"
                >
                  {Array.from({ length: activeChannel?.config?.max_n || 4 }, (_, i) => i + 1).map((num) => (
                    <option key={num} value={num}>{num} 张</option>
                  ))}
                </select>
              </div>

              {(activeChannel?.adapter === 'latent_moss' || activeModelObj?.supports_seed) && (
                <div className="col-span-2 sm:col-span-3">
                  <label className="block text-[11px] text-muted mb-1">随机种子 Seed（可选，留空随机）</label>
                  <input
                    type="number"
                    min={0}
                    max={9007199254740991}
                    value={seed}
                    onChange={(e) => setSeed(e.target.value)}
                    placeholder="留空由 MOSS 自动随机，填写整数可复现画面"
                    className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs font-mono focus:outline-none focus:border-blue-500"
                  />
                </div>
              )}
            </div>

            {activeChannel?.adapter === 'latent_moss' && (
              <div className="text-[11px] text-muted bg-surface-2/80 border border-line rounded-xl px-3 py-2 leading-relaxed">
                MOSS-Image（CFG=1 · Euler + MOSS）：支持中/英完整自然语言与 Danbooru Tag（限 2000 字），自动忽略负面词与权重语法，单账号串行排队；若当前机房直连遇 403，请在「设置」填写该渠道代理。
              </div>
            )}

            {activeChannel?.adapter === 'mengma' && (
              <div className="text-[11px] text-blue-400/90 bg-blue-500/8 border border-blue-500/25 rounded-xl px-3 py-2 leading-relaxed">
                MengMa 猛犸已锁定 <strong>1K 画质</strong>（默认 768×1024 竖图，仅消耗 1 积分/张），后端已自动拦截 2K/4K 尺寸防误扣。
              </div>
            )}

            {activeChannel?.adapter === 'magius' && (
              <div className="text-[11px] text-muted bg-surface-2/80 border border-line rounded-xl px-3 py-2 leading-relaxed">
                Magius GPT-Image-2.6：纯文生图走防超时异步任务队列（最高 300s 窗口），支持 1–4 张参考图编辑，失败自动全额退分。
              </div>
            )}

            {/* Channel-specific toggles */}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {activeModelObj?.supports_nsfw && (
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={nsfw}
                    disabled={activeModelObj.nsfw_only}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setNsfw(checked);
                      if (checked && activeChannel?.adapter === 'pipi') {
                        setResolution('1k');
                        clearRefs();
                      }
                    }}
                    className="rounded accent-blue-600"
                  />
                  <span>{activeModelObj.nsfw_only ? 'NSFW 原生开启（仅 1K 纯文生图）' : '启用 NSFW（仅限 1K 纯文生图）'}</span>
                </label>
              )}

              {activeChannel?.adapter === 'xiadeng' && (
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={filterSmall}
                    onChange={(e) => setFilterSmall(e.target.checked)}
                    className="rounded accent-blue-600"
                  />
                  <span>过滤宽度 &lt;{activeChannel.config?.min_width || 1500}px 自动重出</span>
                </label>
              )}
            </div>

            {/* Reference images for Pipi gpt-image / grok-image / grok-image-2k */}
            {maxRefAllowed > 0 && (
              <div className="pt-1 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-muted">
                  <span>参考图编辑（可选，当前最多 {maxRefAllowed} 张，添加后自动走图改图）</span>
                  {totalRefs > 0 && (
                    <button onClick={clearRefs} className="text-rose-400 hover:underline cursor-pointer">清空参考图</button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                  {refGalleryItems.map((g) => (
                    <div key={g.id} className="relative w-14 h-14 rounded-lg overflow-hidden border border-blue-500/40">
                      <img src={g.thumb_url} alt="" className="w-full h-full object-cover" />
                      <button
                        onClick={() => setRefGalleryItems((prev) => prev.filter((x) => x.id !== g.id))}
                        className="absolute top-0.5 right-0.5 bg-black/70 text-white rounded-full p-0.5 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  {refFiles.map((rf) => (
                    <div key={rf.id} className="relative w-14 h-14 rounded-lg overflow-hidden border border-line">
                      <img src={rf.preview} alt="" className="w-full h-full object-cover" />
                      <button
                        onClick={() => {
                          URL.revokeObjectURL(rf.preview);
                          setRefFiles((prev) => prev.filter((x) => x.id !== rf.id));
                        }}
                        className="absolute top-0.5 right-0.5 bg-black/70 text-white rounded-full p-0.5 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  {totalRefs < maxRefAllowed && (
                    <label className="w-14 h-14 rounded-lg border border-dashed border-line bg-surface-2 hover:border-blue-500/60 flex flex-col items-center justify-center text-muted hover:text-primary cursor-pointer transition">
                      <ImagePlus className="w-4 h-4" />
                      <span className="text-[10px] mt-0.5">添加</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={(e) => handleAddRefFiles(e.target.files)}
                      />
                    </label>
                  )}
                </div>
              </div>
            )}

            {/* Prompt textarea */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="text-[11px] text-muted">最终生图提示词（专家输出自动质检，手改后也可一键质检）</label>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={runManualPromptQc}
                    disabled={qcRunning || !prompt.trim()}
                    title="用 gpt_qc 检查并自动修复油光/发脏/涂抹/质量堆词与缺失 Constraints"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 text-[11px] font-medium hover:bg-emerald-500/20 cursor-pointer disabled:opacity-45"
                  >
                    {qcRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                    质检修复
                  </button>
                  <span className="text-[11px] text-muted">{prompt.length} 字</span>
                </div>
              </div>
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  if (manualQcInfo) setManualQcInfo(null);
                }}
                placeholder="输入画面描述，或让左侧提示词专家 / 永乐大典摇一摇为你生成..."
                className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2.5 text-xs leading-relaxed focus:outline-none focus:border-blue-500"
              />
              {manualQcInfo && (
                <div
                  className={`mt-1.5 text-[11px] px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 ${
                    manualQcInfo.level_after === 'low'
                      ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-600 dark:text-emerald-400'
                      : 'bg-amber-500/10 border-amber-500/25 text-amber-600 dark:text-amber-400'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span className="leading-snug">{manualQcInfo.summary}</span>
                </div>
              )}
            </div>

            <button
              onClick={submitGenerate}
              disabled={submitting || !prompt.trim()}
              className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {totalRefs > 0 ? `参考图编辑生图（${totalRefs} 张参考图）` : '立即生图（WebP 自动入画廊）'}
            </button>
          </div>

          {/* One-time transient error banner (not saved in generation history) */}
          {transientErrors.length > 0 && (
            <div className="space-y-2">
              {transientErrors.map((err) => (
                <div
                  key={err.id}
                  className="bg-rose-500/10 border border-rose-500/35 rounded-2xl p-3 flex items-start justify-between gap-2.5 text-xs"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold text-rose-600 dark:text-rose-400">
                        本次生图报错（仅一次性提示，不记入记录）· {err.title}
                      </div>
                      <div className="text-rose-700 dark:text-rose-300/95 break-words leading-relaxed">{err.message}</div>
                    </div>
                  </div>
                  <button
                    onClick={() => setTransientErrors((prev) => prev.filter((x) => x.id !== err.id))}
                    title="关闭提示"
                    className="p-1 rounded-lg text-rose-400 hover:bg-rose-500/15 shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Recent Generation Jobs & Results */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-muted">最近生图任务（自动存入画廊）</h3>
              <button onClick={loadJobs} className="text-xs text-muted hover:text-primary inline-flex items-center gap-1 cursor-pointer">
                <RefreshCw className="w-3 h-3" /> 刷新
              </button>
            </div>

            {jobs.length === 0 && (
              <div className="bg-surface border border-line rounded-2xl p-8 text-center text-xs text-muted">
                还没有生图记录，填写提示词点击「立即生图」开始创作吧~
              </div>
            )}

            {jobs.filter((job) => job.status !== 'failed').map((job) => (
              <div key={job.id} className="bg-surface border border-line rounded-2xl p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    {job.status === 'running' || job.status === 'queued' ? (
                      <Loader2 className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />
                    ) : (
                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    )}
                    <span className="font-medium truncate">{job.channel_name} · {job.model}</span>
                  </div>
                  <span className="text-[11px] text-muted shrink-0">
                    {job.duration_ms ? `${(job.duration_ms / 1000).toFixed(1)}s` : job.stage} · {formatTime(job.created_at)}
                  </span>
                </div>

                {job.results && job.results.length > 0 && (
                  <div className={job.results.length === 1 ? 'grid grid-cols-1' : 'grid grid-cols-2 gap-2'}>
                    {job.results.map((item) => (
                      <div
                        key={item.id}
                        onClick={() => onOpenGalleryItem(item)}
                        className="group relative rounded-xl overflow-hidden border border-line bg-black/30 cursor-pointer flex items-center justify-center"
                      >
                        <img
                          src={item.thumb_url}
                          alt=""
                          className="w-full max-h-80 object-contain group-hover:scale-[1.01] transition"
                        />
                        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent p-2.5 flex items-center justify-between text-[11px] text-white">
                          <span>{item.width}×{item.height} · {formatBytes(item.bytes)}</span>
                          <Maximize2 className="w-3.5 h-3.5 opacity-85" />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          {/* Official Image Sites Quick Links */}
          <div className="bg-surface border border-line rounded-2xl p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Compass className="w-4 h-4 text-blue-500" />
                官方生图站直达
              </div>
              <button
                onClick={onOpenSites}
                className="text-[11px] text-blue-400 hover:underline cursor-pointer"
              >
                查看全部 {OFFICIAL_SITES.length} 站介绍 →
              </button>
            </div>

            {/* Highlighted web-only official sites (not in workbench) */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                <Star className="w-3.5 h-3.5 fill-amber-400/30" />
                <span>官网专属直达（未接入工作台，建议直接去官网生图）</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {OFFICIAL_SITES.filter((s) => !s.inWorkbench).map((site, idx) => (
                  <a
                    key={site.id}
                    href={site.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group p-3 rounded-xl bg-gradient-to-br from-amber-500/14 via-orange-500/8 to-blue-500/8 border-2 border-amber-500/45 hover:border-amber-400 transition flex flex-col justify-between gap-1.5 shadow-sm"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="w-5 h-5 shrink-0 rounded-md bg-amber-500 text-gray-950 text-[10px] font-bold flex items-center justify-center">
                          {idx + 1}
                        </span>
                        <span className="text-xs font-bold text-primary group-hover:text-amber-600 dark:group-hover:text-amber-300 transition truncate">
                          {site.name}
                        </span>
                        <span className="shrink-0 text-[9.5px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/35 font-semibold">
                          仅官网
                        </span>
                      </div>
                      <ArrowUpRight className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    </div>
                    <div className="text-[10.5px] text-amber-700 dark:text-amber-300 font-medium truncate">
                      {site.models.join(' · ')}
                    </div>
                    <p className="text-[11px] text-muted line-clamp-2 leading-snug">{site.summary}</p>
                  </a>
                ))}
              </div>
            </div>

            {/* Workbench channels official websites */}
            <div className="space-y-1.5 pt-1 border-t border-line">
              <div className="text-[11px] text-muted">工作台已接入渠道 · 官方网页入口</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {OFFICIAL_SITES.filter((s) => s.inWorkbench).map((site, idx) => (
                  <a
                    key={site.id}
                    href={site.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group p-2.5 rounded-xl bg-surface-2/75 border border-line hover:border-blue-500/50 transition flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold text-primary group-hover:text-blue-400 transition truncate">
                        {idx + 3}. {site.name}
                      </span>
                      <ExternalLink className="w-3 h-3 text-muted group-hover:text-blue-400 shrink-0" />
                    </div>
                    <div className="text-[10.5px] text-blue-400/90 truncate">
                      {site.models.join(' · ')}
                    </div>
                    <p className="text-[11px] text-muted line-clamp-2 leading-snug">{site.summary}</p>
                  </a>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
