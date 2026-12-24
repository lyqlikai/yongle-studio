import React, { useEffect, useState } from 'react';
import {
  Search, Plus, Pencil, Trash2, Dices, ArrowRight, Ban, Check, X,
} from 'lucide-react';
import { apiJson, DadianItem, DadianSummary } from '../api';

interface Props {
  summary: DadianSummary | null;
  onRefreshSummary: () => void;
  onSendToStudio: (prompt: string) => void;
  notify: (msg: string) => void;
}

export default function DadianPage({ summary, onRefreshSummary, onSendToStudio, notify }: Props) {
  const [selectedLib, setSelectedLib] = useState<string>('scenes');
  const [viewBanned, setViewBanned] = useState(false);
  const [query, setQuery] = useState('');
  const [nsfwMax, setNsfwMax] = useState<number | ''>('');
  const [items, setItems] = useState<DadianItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);

  // Inline create/edit form (flat workspace, no nested modals)
  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [form, setForm] = useState({
    lib: 'scenes',
    name: '',
    text: '',
    tags: '',
    needs: '',
    nsfw: 0,
    prio: 0,
  });

  // Banned words
  const [banned, setBanned] = useState<{ word: string; note: string }[]>([]);
  const [newBanWord, setNewBanWord] = useState('');
  const [newBanNote, setNewBanNote] = useState('');

  // Quick test roll
  const [testPrompt, setTestPrompt] = useState('');

  const loadItems = async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ lib: selectedLib, limit: '100' });
      if (query.trim()) p.set('q', query.trim());
      if (nsfwMax !== '') p.set('nsfw_max', String(nsfwMax));
      const r = await apiJson<{ total: number; items: DadianItem[] }>(`/api/dadian/items?${p.toString()}`);
      setItems(r.items);
      setTotal(r.total);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setLoading(false);
    }
  };

  const loadBanned = async () => {
    try {
      const r = await apiJson<{ items: any[] }>('/api/dadian/banned');
      setBanned(r.items);
    } catch {}
  };

  useEffect(() => {
    if (viewBanned) loadBanned();
    else loadItems();
  }, [selectedLib, nsfwMax, viewBanned]);

  const startNew = () => {
    setEditingId('new');
    setForm({ lib: selectedLib, name: '', text: '', tags: '', needs: '', nsfw: 0, prio: 0 });
  };

  const startEdit = (it: DadianItem) => {
    setEditingId(it.id);
    setForm({
      lib: it.lib,
      name: it.name,
      text: it.text,
      tags: (it.tags || []).join(', '),
      needs: (it.needs || []).join(', '),
      nsfw: it.nsfw,
      prio: it.prio,
    });
  };

  const saveForm = async () => {
    const payload = {
      lib: form.lib,
      name: form.name.trim(),
      text: form.text.trim(),
      tags: form.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      needs: form.needs.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      nsfw: Number(form.nsfw),
      prio: Number(form.prio),
    };
    if (!payload.name) {
      notify('名称不能为空');
      return;
    }
    try {
      if (editingId === 'new') {
        await apiJson('/api/dadian/items', { method: 'POST', body: JSON.stringify(payload) });
        notify('已新增词条到永乐大典');
      } else if (typeof editingId === 'number') {
        await apiJson(`/api/dadian/items/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
        notify('词条已更新');
      }
      setEditingId(null);
      loadItems();
      onRefreshSummary();
    } catch (e: any) {
      notify(e.message);
    }
  };

  const removeItem = async (id: number) => {
    if (!confirm('确认永久删除这条语料？')) return;
    await apiJson(`/api/dadian/items/${id}`, { method: 'DELETE' });
    notify('已删除词条');
    loadItems();
    onRefreshSummary();
  };

  const addBan = async () => {
    if (!newBanWord.trim()) return;
    const r = await apiJson<{ items: any[] }>('/api/dadian/banned', {
      method: 'POST',
      body: JSON.stringify({ word: newBanWord.trim(), note: newBanNote.trim() }),
    });
    setBanned(r.items);
    setNewBanWord('');
    setNewBanNote('');
    onRefreshSummary();
    notify('已加入禁词表');
  };

  const delBan = async (w: string) => {
    const r = await apiJson<{ items: any[] }>(`/api/dadian/banned/${encodeURIComponent(w)}`, { method: 'DELETE' });
    setBanned(r.items);
    onRefreshSummary();
  };

  const quickRoll = async () => {
    const r = await apiJson<{ prompt: string }>('/api/dadian/roll', {
      method: 'POST',
      body: JSON.stringify({ nsfw_cap: nsfwMax === '' ? 1 : Number(nsfwMax) }),
    });
    setTestPrompt(r.prompt);
  };

  return (
    <div className="h-full flex flex-col lg:flex-row min-h-0">
      {/* Sidebar categories */}
      <aside className="lg:w-56 border-b lg:border-b-0 lg:border-r border-line bg-surface/60 p-2.5 flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-y-auto shrink-0">
        {(summary?.libs || []).map((l) => {
          const active = !viewBanned && selectedLib === l.lib;
          return (
            <button
              key={l.lib}
              onClick={() => {
                setViewBanned(false);
                setSelectedLib(l.lib);
                setEditingId(null);
              }}
              className={`shrink-0 flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition cursor-pointer ${
                active
                  ? 'bg-blue-500/15 text-blue-400 font-semibold border border-blue-500/35'
                  : 'text-muted hover:bg-surface-2 border border-transparent'
              }`}
            >
              <span>{l.label}</span>
              <span className="text-[11px] opacity-75">{l.count}</span>
            </button>
          );
        })}

        <button
          onClick={() => {
            setViewBanned(true);
            setEditingId(null);
          }}
          className={`shrink-0 lg:mt-auto flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs transition cursor-pointer ${
            viewBanned
              ? 'bg-rose-500/15 text-rose-400 font-semibold border border-rose-500/35'
              : 'text-rose-400/80 hover:bg-surface-2 border border-transparent'
          }`}
        >
          <span className="inline-flex items-center gap-1.5"><Ban className="w-3.5 h-3.5" /> 禁词表</span>
          <span className="text-[11px]">{summary?.banned_count ?? 0}</span>
        </button>
      </aside>

      {/* Main area */}
      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {viewBanned ? (
          <div className="p-4 overflow-y-auto space-y-4 max-w-3xl">
            <div>
              <h2 className="text-sm font-semibold">全局禁词表</h2>
              <p className="text-xs text-muted mt-0.5">大典编译与 AI 写词清洗时会自动剔除以下词汇（连同胶片/颗粒/毛孔/复古等内置美感红线）。</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={newBanWord}
                onChange={(e) => setNewBanWord(e.target.value)}
                placeholder="输入禁用词..."
                className="flex-1 min-w-[160px] bg-surface border border-line rounded-xl px-3 py-2 text-xs"
              />
              <input
                value={newBanNote}
                onChange={(e) => setNewBanNote(e.target.value)}
                placeholder="备注（可选）"
                className="flex-1 min-w-[140px] bg-surface border border-line rounded-xl px-3 py-2 text-xs"
              />
              <button onClick={addBan} className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium cursor-pointer">
                添加禁词
              </button>
            </div>
            <div className="space-y-1.5">
              {banned.map((b) => (
                <div key={b.word} className="flex items-center justify-between bg-surface border border-line rounded-xl px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="font-medium text-rose-400">{b.word}</span>
                    {b.note && <span className="text-muted ml-2">· {b.note}</span>}
                  </div>
                  <button onClick={() => delBan(b.word)} className="text-muted hover:text-rose-400 p-1 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            {/* Search & Action bar */}
            <div className="p-3.5 border-b border-line flex flex-wrap items-center gap-2 bg-surface/50">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-3.5 h-3.5 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadItems()}
                  placeholder="搜索名称、正文或标签，回车筛选..."
                  className="w-full bg-surface-2 border border-line rounded-xl pl-8 pr-3 py-2 text-xs focus:outline-none focus:border-blue-500"
                />
              </div>
              <select
                value={nsfwMax}
                onChange={(e) => setNsfwMax(e.target.value === '' ? '' : Number(e.target.value))}
                className="bg-surface-2 border border-line rounded-xl px-2.5 py-2 text-xs"
              >
                <option value="">全部尺度</option>
                <option value={0}>仅 R0 安全</option>
                <option value={1}>R0–R1</option>
                <option value={2}>R0–R2</option>
                <option value={3}>R0–R3</option>
              </select>
              <button onClick={loadItems} className="px-3 py-2 rounded-xl bg-surface-2 border border-line text-xs cursor-pointer">
                搜索
              </button>
              <button
                onClick={startNew}
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> 新增词条
              </button>
            </div>

            {/* Inline editor */}
            {editingId !== null && (
              <div className="m-3.5 p-3.5 rounded-2xl bg-surface border border-blue-500/40 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>{editingId === 'new' ? '新增大典词条' : `编辑词条 #${editingId}`}</span>
                  <button onClick={() => setEditingId(null)} className="text-muted hover:text-primary cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="词条名称（必填）"
                    className="bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
                  />
                  <input
                    value={form.tags}
                    onChange={(e) => setForm({ ...form, tags: e.target.value })}
                    placeholder="标签（逗号分隔，如 霓虹, 雨夜）"
                    className="bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
                  />
                  <div className="flex gap-2">
                    <select
                      value={form.nsfw}
                      onChange={(e) => setForm({ ...form, nsfw: Number(e.target.value) })}
                      className="flex-1 bg-surface-2 border border-line rounded-xl px-2 py-2 text-xs"
                    >
                      <option value={0}>R0 日常</option>
                      <option value={1}>R1 暧昧</option>
                      <option value={2}>R2 露骨</option>
                      <option value={3}>R3 硬核</option>
                    </select>
                    <input
                      type="number"
                      value={form.prio}
                      onChange={(e) => setForm({ ...form, prio: Number(e.target.value) })}
                      placeholder="权重"
                      title="优先级(>=9 为高优先)"
                      className="w-20 bg-surface-2 border border-line rounded-xl px-2 py-2 text-xs"
                    />
                  </div>
                </div>
                <textarea
                  rows={3}
                  value={form.text}
                  onChange={(e) => setForm({ ...form, text: e.target.value })}
                  placeholder="拼装正文描述（直接进入生图提示词的句子）"
                  className="w-full bg-surface-2 border border-line rounded-xl p-2.5 text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setEditingId(null)} className="px-3 py-1.5 rounded-lg bg-surface-2 border border-line text-xs cursor-pointer">
                    取消
                  </button>
                  <button onClick={saveForm} className="inline-flex items-center gap-1 px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer">
                    <Check className="w-3.5 h-3.5" /> 保存词条
                  </button>
                </div>
              </div>
            )}

            {/* Items list */}
            <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2">
              <div className="text-[11px] text-muted">当前分类共 {total} 条（显示前 {items.length} 条）</div>
              {loading && <div className="text-xs text-muted py-6 text-center">加载中...</div>}
              {!loading && items.map((it) => (
                <div key={it.id} className="bg-surface border border-line rounded-xl p-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold">{it.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-muted border border-line">R{it.nsfw}</span>
                      {it.prio >= 8 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-400">prio:{it.prio}</span>
                      )}
                      {(it.tags || []).slice(0, 5).map((t) => (
                        <span key={t} className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-muted">{t}</span>
                      ))}
                    </div>
                    {it.text && <p className="text-xs text-muted leading-relaxed">{it.text}</p>}
                  </div>
                  <div className="flex gap-1 shrink-0">
                    <button onClick={() => startEdit(it)} className="p-2 rounded-lg hover:bg-surface-2 text-muted hover:text-primary cursor-pointer">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={() => removeItem(it.id)} className="p-2 rounded-lg hover:bg-surface-2 text-muted hover:text-rose-400 cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Footer quick compile tester */}
            <div className="p-3 border-t border-line bg-surface/80 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">在线试拼装（实时验证大典词库与兼容规则）</span>
                <div className="flex gap-2">
                  <button
                    onClick={quickRoll}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-2 border border-line text-xs hover:border-blue-500/50 cursor-pointer"
                  >
                    <Dices className="w-3.5 h-3.5 text-blue-500" /> 试抽一条
                  </button>
                  {testPrompt && (
                    <button
                      onClick={() => onSendToStudio(testPrompt)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer"
                    >
                      去生图 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              {testPrompt && (
                <div className="text-xs text-primary bg-surface-2 border border-line rounded-xl p-2.5 max-h-24 overflow-y-auto">
                  {testPrompt}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
