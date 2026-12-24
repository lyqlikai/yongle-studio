import React, { useEffect, useMemo, useState } from 'react';
import {
  Upload, Search, Copy, Check, ArrowRight, BookPlus, Trash2,
  Loader2, Palette, Sparkles, Camera,
} from 'lucide-react';
import { apiJson, copyText, formatTime, LLMProvider, ReverseRecord } from '../api';

interface Props {
  llmProviders: LLMProvider[];
  settings: Record<string, string>;
  initialGalleryId: string | null;
  onClearInitialGallery: () => void;
  onSendToStudio: (prompt: string) => void;
  onDadianChanged: () => void;
  notify: (msg: string) => void;
}

export default function ReversePage({
  llmProviders,
  settings,
  initialGalleryId,
  onClearInitialGallery,
  onSendToStudio,
  onDadianChanged,
  notify,
}: Props) {
  const visionOptions = useMemo(() => {
    const out: { key: string; providerId: string; model: string; label: string }[] = [];
    for (const p of llmProviders) {
      if (!p.enabled || !p.supports_vision) continue;
      for (const m of p.models) {
        if (m.vision === false) continue;
        out.push({
          key: `${p.id}::${m.id}`,
          providerId: p.id,
          model: m.id,
          label: m.label || `${p.name} · ${m.id}`,
        });
      }
    }
    return out;
  }, [llmProviders]);

  const [selectedVisionKey, setSelectedVisionKey] = useState('');
  useEffect(() => {
    if (!selectedVisionKey && visionOptions.length > 0) {
      const def = settings.default_vision_llm_id;
      const found = visionOptions.find((x) => x.key === def) || visionOptions[0];
      setSelectedVisionKey(found.key);
    }
  }, [visionOptions, settings.default_vision_llm_id, selectedVisionKey]);

  const activeVision = visionOptions.find((x) => x.key === selectedVisionKey) || visionOptions[0];

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [galleryId, setGalleryId] = useState<string | null>(null);
  const [mode, setMode] = useState<'full' | 'style'>('full');
  const [targetFormat, setTargetFormat] = useState<'zh' | 'en' | 'en_tag'>('zh');
  const [focusNote, setFocusNote] = useState('');
  const [analyzing, setAnalyzing] = useState(false);

  const [records, setRecords] = useState<ReverseRecord[]>([]);
  const [current, setCurrent] = useState<ReverseRecord | null>(null);
  const [editedPrompt, setEditedPrompt] = useState('');
  const [copiedHex, setCopiedHex] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [candidates, setCandidates] = useState<any[]>([]);
  const [checkedIdx, setCheckedIdx] = useState<Set<number>>(new Set());

  const loadRecords = async () => {
    try {
      const r = await apiJson<{ items: ReverseRecord[] }>('/api/reverse/records?limit=30');
      setRecords(r.items);
      if (!current && r.items.length > 0) {
        setCurrent(r.items[0]);
        setEditedPrompt(r.items[0].prompt);
        if (!file && !galleryId && r.items[0].image_filename) {
          setPreviewUrl(`/api/reverse/image/${r.items[0].image_filename}`);
        }
      }
    } catch {}
  };

  useEffect(() => {
    loadRecords();
  }, []);

  useEffect(() => {
    if (initialGalleryId) {
      setGalleryId(initialGalleryId);
      setFile(null);
      setPreviewUrl(`/api/gallery/${initialGalleryId}/image`);
      onClearInitialGallery();
    }
  }, [initialGalleryId, onClearInitialGallery]);

  // Global Ctrl+V image paste
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const it of Array.from(items)) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            pickLocalFile(f);
            notify('已从剪贴板载入参考图');
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [notify]);

  const pickLocalFile = (f: File) => {
    if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl);
    setFile(f);
    setGalleryId(null);
    setPreviewUrl(URL.createObjectURL(f));
  };

  const runAnalyze = async () => {
    if (!file && !galleryId) {
      notify('请先上传参考图或 Ctrl+V 粘贴图片');
      return;
    }
    if (!activeVision) {
      notify('未找到支持视觉的 LLM 模型，请在设置页开启视觉能力');
      return;
    }
    setAnalyzing(true);
    setCandidates([]);
    try {
      const fd = new FormData();
      if (file) fd.append('file', file);
      if (galleryId) fd.append('gallery_id', galleryId);
      fd.append('mode', mode);
      fd.append('target_format', targetFormat);
      fd.append('focus_note', focusNote);
      fd.append('llm_provider_id', activeVision.providerId);
      fd.append('llm_model', activeVision.model);
      const rec = await apiJson<ReverseRecord>('/api/reverse/analyze', { method: 'POST', body: fd });
      setCurrent(rec);
      setEditedPrompt(rec.prompt);
      setRecords((prev) => [rec, ...prev.filter((x) => x.id !== rec.id)]);
      notify(mode === 'style' ? '画面风格与色卡提取完成' : '高保真提示词反推完成');
    } catch (e: any) {
      notify(e.message);
    } finally {
      setAnalyzing(false);
    }
  };

  const runExtractDadian = async () => {
    if (!editedPrompt.trim()) return;
    setExtracting(true);
    try {
      const r = await apiJson<{ candidates: any[] }>('/api/reverse/extract-dadian', {
        method: 'POST',
        body: JSON.stringify({
          prompt: editedPrompt,
          llm_provider_id: activeVision?.providerId,
          llm_model: activeVision?.model,
        }),
      });
      setCandidates(r.candidates);
      setCheckedIdx(new Set(r.candidates.map((_, i) => i)));
    } catch (e: any) {
      notify(e.message);
    } finally {
      setExtracting(false);
    }
  };

  const saveCandidatesToDadian = async () => {
    const selected = candidates.filter((_, i) => checkedIdx.has(i));
    if (selected.length === 0) return;
    let ok = 0;
    for (const c of selected) {
      try {
        await apiJson('/api/dadian/items', { method: 'POST', body: JSON.stringify(c) });
        ok++;
      } catch {}
    }
    notify(`已成功收入 ${ok} 条词条到永乐大典`);
    setCandidates([]);
    onDadianChanged();
  };

  const deleteRecord = async (rid: string) => {
    await apiJson(`/api/reverse/records/${rid}`, { method: 'DELETE' });
    setRecords((prev) => prev.filter((x) => x.id !== rid));
    if (current?.id === rid) {
      setCurrent(null);
      setEditedPrompt('');
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Upload + History */}
        <div className="lg:col-span-5 space-y-4">
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f && f.type.startsWith('image/')) pickLocalFile(f);
            }}
            className="bg-surface border border-dashed border-line rounded-2xl p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">参考图上传</span>
              <span className="text-[11px] text-muted">拖拽 / 选图 / Ctrl+V 粘贴</span>
            </div>

            {previewUrl ? (
              <div className="relative rounded-xl overflow-hidden bg-surface-2 border border-line">
                <img src={previewUrl} alt="参考图" className="w-full max-h-72 object-contain" />
                <label className="absolute bottom-2.5 right-2.5 px-3 py-1.5 rounded-lg bg-black/70 text-white text-xs cursor-pointer inline-flex items-center gap-1.5 hover:bg-black/85">
                  <Camera className="w-3.5 h-3.5" /> 更换图片
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && pickLocalFile(e.target.files[0])} />
                </label>
              </div>
            ) : (
              <label className="h-52 rounded-xl bg-surface-2 hover:bg-surface-3/60 transition flex flex-col items-center justify-center gap-2 cursor-pointer text-muted">
                <Upload className="w-6 h-6 text-blue-500" />
                <span className="text-xs font-medium text-primary">点击选择图片、拍照或拖入此处</span>
                <span className="text-[11px]">自动等比缩放至 ≤2048px，支持 4K 原图无报错</span>
                <input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && pickLocalFile(e.target.files[0])} />
              </label>
            )}

            <div className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setMode('full')}
                  className={`py-2 px-3 rounded-xl text-xs font-medium border transition cursor-pointer flex items-center justify-center gap-1.5 ${
                    mode === 'full'
                      ? 'bg-blue-500/15 border-blue-500/50 text-blue-400'
                      : 'bg-surface-2 border-line text-muted'
                  }`}
                >
                  <Search className="w-3.5 h-3.5" /> 完整画面反推
                </button>
                <button
                  onClick={() => setMode('style')}
                  className={`py-2 px-3 rounded-xl text-xs font-medium border transition cursor-pointer flex items-center justify-center gap-1.5 ${
                    mode === 'style'
                      ? 'bg-blue-500/15 border-blue-500/50 text-blue-400'
                      : 'bg-surface-2 border-line text-muted'
                  }`}
                >
                  <Palette className="w-3.5 h-3.5" /> 提取风格 + 色卡
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <select
                  value={selectedVisionKey}
                  onChange={(e) => setSelectedVisionKey(e.target.value)}
                  className="bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs truncate focus:outline-none focus:border-blue-500"
                >
                  {visionOptions.map((v) => (
                    <option key={v.key} value={v.key}>{v.label}</option>
                  ))}
                </select>
                <select
                  value={targetFormat}
                  onChange={(e) => setTargetFormat(e.target.value as any)}
                  className="bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs focus:outline-none focus:border-blue-500"
                >
                  <option value="zh">输出：中文自然语言</option>
                  <option value="en">输出：English Prompt</option>
                  <option value="en_tag">输出：Danbooru Tag</option>
                </select>
              </div>

              <input
                value={focusNote}
                onChange={(e) => setFocusNote(e.target.value)}
                placeholder="补充复刻重点（可选，如：重点保留打光和构图，去掉文字）"
                className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-blue-500"
              />

              <button
                onClick={runAnalyze}
                disabled={analyzing || (!file && !galleryId)}
                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {analyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {analyzing ? '视觉模型分析中...' : mode === 'style' ? '开始提取风格与色卡' : '开始高保真反推'}
              </button>
            </div>
          </div>

          {/* History */}
          <div className="bg-surface border border-line rounded-2xl p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-muted">最近反推记录（{records.length}）</div>
            {records.length === 0 && <div className="text-xs text-muted py-4 text-center">暂无反推记录</div>}
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {records.map((r) => (
                <div
                  key={r.id}
                  onClick={() => {
                    setCurrent(r);
                    setEditedPrompt(r.prompt);
                    setPreviewUrl(`/api/reverse/image/${r.image_filename}`);
                    setCandidates([]);
                  }}
                  className={`flex items-center gap-2.5 p-2 rounded-xl border cursor-pointer transition ${
                    current?.id === r.id ? 'border-blue-500/50 bg-blue-500/10' : 'border-line bg-surface-2/60 hover:bg-surface-2'
                  }`}
                >
                  <img
                    src={`/api/reverse/image/${r.image_filename}`}
                    alt=""
                    className="w-11 h-11 rounded-lg object-cover shrink-0 bg-surface"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">{r.prompt.slice(0, 32) || '无正文'}</div>
                    <div className="text-[11px] text-muted">
                      {r.mode === 'style' ? '风格提取' : '完整反推'} · {r.llm_model} · {formatTime(r.created_at)}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteRecord(r.id);
                    }}
                    className="p-1.5 text-muted hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Structured Result */}
        <div className="lg:col-span-7 space-y-4">
          {!current ? (
            <div className="bg-surface border border-line rounded-2xl p-12 text-center space-y-2 text-muted">
              <Search className="w-7 h-7 mx-auto text-blue-500/70" />
              <div className="text-sm font-medium text-primary">上传参考图，一键反推高质量提示词</div>
              <p className="text-xs max-w-md mx-auto">
                借鉴 HuanHua-Canvas 四步视觉观察法，自动提炼视觉锚点、代表色卡（HEX）与高保真 Prompt，支持一键发去生图或拆词收入永乐大典。
              </p>
            </div>
          ) : (
            <div className="bg-surface border border-line rounded-2xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-line">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-400">
                    {current.mode === 'style' ? '风格提取模式' : '完整画面反推'}
                  </span>
                  <span className="text-xs text-muted">{current.image_w}×{current.image_h} · {current.llm_model}</span>
                </div>
                <span className="text-[11px] text-muted">{formatTime(current.created_at)}</span>
              </div>

              {current.anchors.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold">{current.mode === 'style' ? '核心风格要点' : '视觉锚点'}</div>
                  <ul className="space-y-1">
                    {current.anchors.map((a, i) => (
                      <li key={i} className="text-xs text-muted bg-surface-2 border border-line rounded-lg px-3 py-1.5">
                        {i + 1}. {a}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {current.palette.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold">识别代表色卡（点击复制 HEX）</div>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                    {current.palette.map((hex) => (
                      <button
                        key={hex}
                        onClick={async () => {
                          await copyText(hex);
                          setCopiedHex(hex);
                          setTimeout(() => setCopiedHex(''), 1200);
                          notify(`已复制色值 ${hex}`);
                        }}
                        className="flex flex-col items-center gap-1 p-1.5 rounded-xl bg-surface-2 border border-line hover:border-blue-500/50 cursor-pointer"
                      >
                        <div className="w-full h-7 rounded-lg border border-white/15" style={{ backgroundColor: hex }} />
                        <span className="text-[11px] font-mono text-muted">
                          {copiedHex === hex ? '已复制' : hex}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold">反推 Prompt（可直接微调）</label>
                  <span className="text-[11px] text-muted">{editedPrompt.length} 字</span>
                </div>
                <textarea
                  rows={7}
                  value={editedPrompt}
                  onChange={(e) => setEditedPrompt(e.target.value)}
                  className="w-full bg-surface-2 border border-line rounded-xl p-3 text-xs leading-relaxed focus:outline-none focus:border-blue-500"
                />
              </div>

              {current.uncertain && (
                <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-2">
                  不确定项提示：{current.uncertain}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onSendToStudio(editedPrompt)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 cursor-pointer"
                >
                  发去创作台生图 <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={async () => {
                    await copyText(editedPrompt);
                    notify('已复制反推提示词');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface-2 border border-line text-xs hover:text-primary cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" /> 复制正文
                </button>
                <button
                  onClick={runExtractDadian}
                  disabled={extracting}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface-2 border border-line text-xs hover:border-blue-500/50 cursor-pointer disabled:opacity-50"
                >
                  {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookPlus className="w-3.5 h-3.5 text-blue-500" />}
                  拆词存入永乐大典
                </button>
              </div>

              {/* Inline extracted candidates */}
              {candidates.length > 0 && (
                <div className="p-3 rounded-xl bg-surface-2 border border-blue-500/30 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">勾选要收入永乐大典的词条：</span>
                    <button
                      onClick={saveCandidatesToDadian}
                      className="px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer"
                    >
                      确认入库（{checkedIdx.size}）
                    </button>
                  </div>
                  {candidates.map((c, idx) => (
                    <label key={idx} className="flex items-start gap-2.5 p-2 rounded-lg bg-surface border border-line text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checkedIdx.has(idx)}
                        onChange={() => {
                          setCheckedIdx((prev) => {
                            const next = new Set(prev);
                            if (next.has(idx)) next.delete(idx);
                            else next.add(idx);
                            return next;
                          });
                        }}
                        className="mt-0.5 accent-blue-600"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">
                          <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-400 mr-1.5">{c.lib}</span>
                          {c.name}
                        </div>
                        <div className="text-muted mt-0.5">{c.text}</div>
                      </div>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
