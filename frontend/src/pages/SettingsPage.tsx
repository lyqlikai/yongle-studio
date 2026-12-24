import React, { useEffect, useState } from 'react';
import {
  Plus, Save, Trash2, Plug, Check, Loader2, HardDrive, Bot, Image as ImageIcon, RefreshCw, Wallet,
} from 'lucide-react';
import { apiJson, ChannelQuota, ImageChannel, LLMProvider, quotaBadgeClass, SettingsBundle } from '../api';

interface Props {
  bundle: SettingsBundle | null;
  quotas: Record<string, ChannelQuota>;
  quotasLoading: boolean;
  onRefreshQuotas: () => Promise<void> | void;
  onReload: () => Promise<void>;
  notify: (msg: string) => void;
}

/**
 * 严格遵循扁平设置工作区原则（flat-settings-workspace & Apple HIG）：
 * 同页分区展示，所有 LLM 渠道凭据/模型/专家系统词、生图渠道与存储策略全部内联编辑，无弹窗嵌套。
 */
export default function SettingsPage({ bundle, quotas, quotasLoading, onRefreshQuotas, onReload, notify }: Props) {
  const [globalSettings, setGlobalSettings] = useState<Record<string, string>>({});
  const [savingGlobal, setSavingGlobal] = useState(false);

  // Scoped inline drafts by entity id
  const [llmDrafts, setLlmDrafts] = useState<Record<string, any>>({});
  const [chDrafts, setChDrafts] = useState<Record<string, any>>({});
  const [testingId, setTestingId] = useState<string>('');
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; msg: string }>>({});

  // New provider/channel inline forms
  const [addingLlm, setAddingLlm] = useState(false);
  const [newLlm, setNewLlm] = useState({
    name: '',
    protocol: 'openai_chat',
    base_url: '',
    api_key: '',
    model_ids: '',
    supports_vision: true,
  });

  const [addingCh, setAddingCh] = useState(false);
  const [newCh, setNewCh] = useState({
    name: '',
    adapter: 'openai_compat',
    base_url: '',
    api_key: '',
    model_ids: 'gpt-image-2.6',
    proxy_url: '',
  });

  useEffect(() => {
    if (!bundle) return;
    setGlobalSettings(bundle.settings);
    const ld: Record<string, any> = {};
    for (const p of bundle.llm_providers) {
      ld[p.id] = {
        name: p.name,
        protocol: p.protocol,
        base_url: p.base_url,
        api_key: '',
        model_ids: p.models.map((m) => m.id).join(', '),
        default_model: p.default_model,
        supports_vision: p.supports_vision,
        system_prompt_override: p.system_prompt_override || '',
        enabled: p.enabled,
      };
    }
    setLlmDrafts(ld);

    const cd: Record<string, any> = {};
    for (const c of bundle.image_channels) {
      cd[c.id] = {
        name: c.name,
        adapter: c.adapter,
        base_url: c.base_url,
        api_key: '',
        default_model: c.default_model,
        proxy_url: c.proxy_url || '',
        expires_at: c.expires_at || '',
        note: c.note || '',
        enabled: c.enabled,
      };
    }
    setChDrafts(cd);
  }, [bundle]);

  const saveGlobal = async () => {
    setSavingGlobal(true);
    try {
      await apiJson('/api/settings', { method: 'PUT', body: JSON.stringify(globalSettings) });
      await onReload();
      notify('全局设置已保存');
    } catch (e: any) {
      notify(e.message);
    } finally {
      setSavingGlobal(false);
    }
  };

  const saveLlm = async (p: LLMProvider) => {
    const d = llmDrafts[p.id];
    if (!d) return;
    const ids = d.model_ids.split(/[,，\n]/).map((s: string) => s.trim()).filter(Boolean);
    const models = ids.map((id: string) => {
      const old = p.models.find((x) => x.id === id);
      return old || { id, label: id, vision: d.supports_vision };
    });
    const payload: any = {
      name: d.name,
      protocol: d.protocol,
      base_url: d.base_url,
      models,
      default_model: ids.includes(d.default_model) ? d.default_model : ids[0] || '',
      supports_vision: d.supports_vision,
      system_prompt_override: d.system_prompt_override,
      enabled: d.enabled,
    };
    if (d.api_key.trim()) payload.api_key = d.api_key.trim();
    await apiJson(`/api/llm-providers/${p.id}`, { method: 'PUT', body: JSON.stringify(payload) });
    await onReload();
    notify(`已保存 LLM 渠道：${d.name}`);
  };

  const createLlm = async () => {
    const ids = newLlm.model_ids.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
    if (!newLlm.name.trim() || !newLlm.base_url.trim() || ids.length === 0) {
      notify('请填写渠道名称、Base URL 和至少一个模型 ID');
      return;
    }
    await apiJson('/api/llm-providers', {
      method: 'POST',
      body: JSON.stringify({
        name: newLlm.name.trim(),
        protocol: newLlm.protocol,
        base_url: newLlm.base_url.trim(),
        api_key: newLlm.api_key.trim(),
        models: ids.map((id) => ({ id, label: id, vision: newLlm.supports_vision })),
        default_model: ids[0],
        supports_vision: newLlm.supports_vision,
      }),
    });
    setAddingLlm(false);
    setNewLlm({ name: '', protocol: 'openai_chat', base_url: '', api_key: '', model_ids: '', supports_vision: true });
    await onReload();
    notify('已新增 LLM 渠道');
  };

  const testLlm = async (id: string) => {
    setTestingId(id);
    try {
      const r = await apiJson<any>(`/api/llm-providers/${id}/test`, { method: 'POST', body: '{}' });
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: r.ok, msg: r.ok ? `连接正常 (${r.model})` : r.error || '连接失败' },
      }));
    } catch (e: any) {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, msg: e.message } }));
    } finally {
      setTestingId('');
    }
  };

  const saveCh = async (c: ImageChannel) => {
    const d = chDrafts[c.id];
    if (!d) return;
    const payload: any = {
      name: d.name,
      adapter: d.adapter,
      base_url: d.base_url,
      default_model: d.default_model,
      proxy_url: d.proxy_url,
      expires_at: d.expires_at,
      note: d.note,
      enabled: d.enabled,
    };
    if (d.api_key.trim()) payload.api_key = d.api_key.trim();
    await apiJson(`/api/image-channels/${c.id}`, { method: 'PUT', body: JSON.stringify(payload) });
    await onReload();
    notify(`已保存生图渠道：${d.name}`);
  };

  const createCh = async () => {
    const ids = newCh.model_ids.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
    if (!newCh.name.trim() || !newCh.base_url.trim() || ids.length === 0) {
      notify('请填写渠道名称、Base URL 和模型 ID');
      return;
    }
    const isMoss = newCh.adapter === 'latent_moss';
    const isMengma = newCh.adapter === 'mengma';
    const isMagius = newCh.adapter === 'magius';
    await apiJson('/api/image-channels', {
      method: 'POST',
      body: JSON.stringify({
        name: newCh.name.trim(),
        adapter: newCh.adapter,
        base_url: newCh.base_url.trim(),
        api_key: newCh.api_key.trim(),
        proxy_url: newCh.proxy_url.trim(),
        default_model: ids[0],
        config: isMoss
          ? { max_n: 2, sampler: 'euler', scheduler: 'moss', default_steps: 4, min_steps: 4, max_steps: 8 }
          : isMengma
          ? { max_n: 4, locked_tier: '1k', default_size: '768x1024', supports_edits: true }
          : isMagius
          ? { max_n: 2, response_format: 'url', max_concurrency: 4, supports_edits: true }
          : { max_n: 4 },
        models: ids.map((id) =>
          isMoss
            ? {
                id,
                label: id,
                resolutions: ['portrait', 'square', 'landscape'],
                default_resolution: 'portrait',
                supports_steps: true,
                steps_range: [4, 8],
                default_steps: 4,
                supports_seed: true,
                sizes: ['928x1536', '1024x1024', '1536x928'],
                default_size: '928x1536',
              }
            : isMengma
            ? {
                id,
                label: `${id} (锁定 1K)`,
                resolutions: ['1k'],
                default_resolution: '1k',
                max_ref_images: 4,
                sizes: ['768x1024', '864x1152', '648x1152', '1024x1024', '1152x864', '1152x648'],
                default_size: '768x1024',
              }
            : isMagius
            ? {
                id,
                label: id,
                max_ref_images: 4,
                sizes: ['1024x1536', '1024x1365', '1024x1792', '1024x1024', '1536x1024', '1365x1024', '1792x1024', '2048x878'],
                default_size: '1024x1536',
              }
            : {
                id,
                label: id,
                sizes: ['1024x1536', '1536x1024', '1024x1024'],
                default_size: '1024x1536',
              }
        ),
      }),
    });
    setAddingCh(false);
    setNewCh({ name: '', adapter: 'openai_compat', base_url: '', api_key: '', model_ids: 'gpt-image-2.6', proxy_url: '' });
    await onReload();
    notify('已新增生图渠道');
  };

  const testCh = async (id: string) => {
    setTestingId(id);
    try {
      const r = await apiJson<any>(`/api/image-channels/${id}/test`, { method: 'POST' });
      const okMsg = r.detail
        ? `200 OK · ${r.latency_ms}ms · ${r.detail}`
        : `200 OK · ${r.latency_ms}ms · ${r.models?.length || 0} 个模型`;
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: r.ok, msg: r.ok ? okMsg : r.error || `HTTP ${r.status}` },
      }));
    } catch (e: any) {
      setTestResults((prev) => ({ ...prev, [id]: { ok: false, msg: e.message } }));
    } finally {
      setTestingId('');
    }
  };

  const saveDefaultImageChannel = async (channelId?: string, model?: string) => {
    setSavingGlobal(true);
    try {
      const next = {
        ...globalSettings,
        default_image_channel_id: channelId ?? globalSettings.default_image_channel_id ?? '',
        default_image_model: model ?? globalSettings.default_image_model ?? '',
      };
      setGlobalSettings(next);
      await apiJson('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_image_channel_id: next.default_image_channel_id,
          default_image_model: next.default_image_model,
        }),
      });
      await onReload();
      notify('默认生图渠道已保存');
    } catch (e: any) {
      notify(e.message);
    } finally {
      setSavingGlobal(false);
    }
  };

  if (!bundle) return <div className="p-8 text-center text-xs text-muted">加载设置中...</div>;

  const enabledImageChannels = bundle.image_channels.filter((c) => c.enabled);
  const selectedDefaultImgCh =
    enabledImageChannels.find((c) => c.id === globalSettings.default_image_channel_id) ||
    enabledImageChannels[0] ||
    null;

  const allLlmChoices = bundle.llm_providers.flatMap((p) =>
    p.models.map((m) => ({ key: `${p.id}::${m.id}`, label: `${p.name} · ${m.id}`, vision: p.supports_vision && m.vision !== false }))
  );

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="max-w-5xl mx-auto space-y-6 pb-8">
        {/* SECTION 1: LLM Providers & Expert System Prompt */}
        <section className="bg-surface border border-line rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-blue-500" />
              <h2 className="text-sm font-semibold">大语言模型（LLM）与提示词专家</h2>
            </div>
            <button
              onClick={() => setAddingLlm((v) => !v)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-medium cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> 添加 LLM 渠道
            </button>
          </div>

          {addingLlm && (
            <div className="p-3.5 rounded-xl bg-surface-2 border border-blue-500/40 space-y-2.5">
              <div className="text-xs font-semibold">新增 LLM 渠道（支持 4 种主流协议）</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input value={newLlm.name} onChange={(e) => setNewLlm({ ...newLlm, name: e.target.value })} placeholder="渠道名称（如 OpenAI 中转）" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <select value={newLlm.protocol} onChange={(e) => setNewLlm({ ...newLlm, protocol: e.target.value })} className="bg-surface border border-line rounded-lg px-3 py-2 text-xs">
                  <option value="openai_chat">OpenAI Chat Completions (/v1/chat/completions)</option>
                  <option value="openai_responses">OpenAI Responses (/v1/responses)</option>
                  <option value="anthropic_messages">Anthropic Messages (/v1/messages)</option>
                  <option value="gemini_native">Google Gemini Native (/v1beta)</option>
                </select>
                <input value={newLlm.base_url} onChange={(e) => setNewLlm({ ...newLlm, base_url: e.target.value })} placeholder="Base URL（如 https://api.example.com/v1）" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <input type="password" value={newLlm.api_key} onChange={(e) => setNewLlm({ ...newLlm, api_key: e.target.value })} placeholder="API Key" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <input value={newLlm.model_ids} onChange={(e) => setNewLlm({ ...newLlm, model_ids: e.target.value })} placeholder="模型 ID（逗号分隔多个）" className="sm:col-span-2 bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
              </div>
              <div className="flex items-center justify-between">
                <label className="text-xs inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={newLlm.supports_vision} onChange={(e) => setNewLlm({ ...newLlm, supports_vision: e.target.checked })} className="accent-blue-600" />
                  支持图片多模态（可用于反推工坊）
                </label>
                <div className="flex gap-2">
                  <button onClick={() => setAddingLlm(false)} className="px-3 py-1.5 rounded-lg bg-surface border border-line text-xs cursor-pointer">取消</button>
                  <button onClick={createLlm} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer">确认添加</button>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {bundle.llm_providers.map((p) => {
              const d = llmDrafts[p.id] || {};
              const tr = testResults[p.id];
              return (
                <div key={p.id} className="p-3.5 rounded-xl bg-surface-2/70 border border-line space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!!d.enabled}
                        onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, enabled: e.target.checked } })}
                        className="accent-blue-600"
                      />
                      <span className="text-xs font-semibold">{p.name}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-surface border border-line text-muted font-mono">{p.protocol}</span>
                      {p.has_key && <span className="text-[11px] text-emerald-400 font-mono">{p.api_key_masked}</span>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button onClick={() => testLlm(p.id)} disabled={testingId === p.id} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface border border-line text-xs hover:border-blue-500/50 cursor-pointer">
                        {testingId === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plug className="w-3 h-3" />} 测试
                      </button>
                      <button onClick={() => saveLlm(p)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer">
                        <Save className="w-3 h-3" /> 保存
                      </button>
                      <button
                        onClick={async () => {
                          if (!confirm(`删除 LLM 渠道 ${p.name}？`)) return;
                          await apiJson(`/api/llm-providers/${p.id}`, { method: 'DELETE' });
                          await onReload();
                        }}
                        className="p-1.5 rounded-lg text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {tr && (
                    <div className={`text-[11px] px-2.5 py-1 rounded-lg ${tr.ok ? 'bg-emerald-500/12 text-emerald-400' : 'bg-rose-500/12 text-rose-400'}`}>
                      {tr.msg}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input value={d.name || ''} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, name: e.target.value } })} placeholder="名称" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs" />
                    <select value={d.protocol || 'openai_chat'} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, protocol: e.target.value } })} className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs">
                      <option value="openai_chat">openai_chat</option>
                      <option value="openai_responses">openai_responses</option>
                      <option value="anthropic_messages">anthropic_messages</option>
                      <option value="gemini_native">gemini_native</option>
                    </select>
                    <input value={d.base_url || ''} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, base_url: e.target.value } })} placeholder="Base URL" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs" />
                    <input value={d.model_ids || ''} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, model_ids: e.target.value } })} placeholder="模型 ID（逗号分隔）" className="sm:col-span-2 bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs font-mono" />
                    <input type="password" value={d.api_key || ''} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, api_key: e.target.value } })} placeholder="留空不改原 Key，填入则覆盖" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs" />
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={!!d.supports_vision} onChange={(e) => setLlmDrafts({ ...llmDrafts, [p.id]: { ...d, supports_vision: e.target.checked } })} className="accent-blue-600" />
                      支持视觉多模态（反推可用）
                    </label>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Default model routing + Expert prompt */}
          <div className="pt-2 border-t border-line space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-muted mb-1">默认提示词专家对话模型</label>
                <select
                  value={globalSettings.default_chat_llm_id || ''}
                  onChange={(e) => setGlobalSettings({ ...globalSettings, default_chat_llm_id: e.target.value })}
                  className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
                >
                  {allLlmChoices.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-muted mb-1">默认反推工坊视觉模型</label>
                <select
                  value={globalSettings.default_vision_llm_id || ''}
                  onChange={(e) => setGlobalSettings({ ...globalSettings, default_vision_llm_id: e.target.value })}
                  className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
                >
                  {allLlmChoices.filter((o) => o.vision).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">内置「生图提示词专家」系统提示词（随时可改）</label>
              <textarea
                rows={5}
                value={globalSettings.expert_system_prompt || ''}
                onChange={(e) => setGlobalSettings({ ...globalSettings, expert_system_prompt: e.target.value })}
                className="w-full bg-surface-2 border border-line rounded-xl p-3 text-xs leading-relaxed"
              />
            </div>
          </div>
        </section>

        {/* SECTION 2: Image Channels */}
        <section className="bg-surface border border-line rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-line">
            <div className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-blue-500" />
              <h2 className="text-sm font-semibold">生图接口渠道</h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => onRefreshQuotas()}
                disabled={quotasLoading}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-2 border border-line text-xs font-medium hover:border-blue-500/50 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${quotasLoading ? 'animate-spin' : ''}`} />
                刷新额度
              </button>
              <button
                onClick={() => setAddingCh((v) => !v)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-surface-2 border border-line text-xs font-medium hover:border-blue-500/50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> 添加生图渠道
              </button>
            </div>
          </div>

          {/* Default image channel & model inline selector */}
          <div className="p-3.5 rounded-xl bg-surface-2/80 border border-line grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div className="sm:col-span-5">
              <label className="block text-[11px] text-muted mb-1">默认生图渠道（打开创作台自动选中）</label>
              <select
                value={selectedDefaultImgCh?.id || ''}
                onChange={(e) => {
                  const cid = e.target.value;
                  const ch = enabledImageChannels.find((x) => x.id === cid);
                  const defM = ch?.default_model || ch?.models[0]?.id || '';
                  setGlobalSettings({
                    ...globalSettings,
                    default_image_channel_id: cid,
                    default_image_model: defM,
                  });
                }}
                className="w-full bg-surface border border-line rounded-xl px-3 py-2 text-xs font-medium focus:outline-none focus:border-blue-500"
              >
                {enabledImageChannels.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
                {enabledImageChannels.length === 0 && <option value="">暂无已启用渠道</option>}
              </select>
            </div>
            <div className="sm:col-span-5">
              <label className="block text-[11px] text-muted mb-1">默认生图模型</label>
              <select
                value={
                  selectedDefaultImgCh?.models.some((m) => m.id === globalSettings.default_image_model)
                    ? globalSettings.default_image_model
                    : selectedDefaultImgCh?.default_model || selectedDefaultImgCh?.models[0]?.id || ''
                }
                onChange={(e) =>
                  setGlobalSettings({
                    ...globalSettings,
                    default_image_channel_id: selectedDefaultImgCh?.id || '',
                    default_image_model: e.target.value,
                  })
                }
                className="w-full bg-surface border border-line rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-blue-500"
              >
                {(selectedDefaultImgCh?.models || []).map((m) => (
                  <option key={m.id} value={m.id}>{m.label || m.id}</option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <button
                onClick={() =>
                  saveDefaultImageChannel(
                    selectedDefaultImgCh?.id || '',
                    selectedDefaultImgCh?.models.some((m) => m.id === globalSettings.default_image_model)
                      ? globalSettings.default_image_model
                      : selectedDefaultImgCh?.default_model || selectedDefaultImgCh?.models[0]?.id || ''
                  )
                }
                disabled={savingGlobal || !selectedDefaultImgCh}
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 cursor-pointer disabled:opacity-50"
              >
                <Check className="w-3.5 h-3.5" /> 保存默认
              </button>
            </div>
          </div>

          {addingCh && (
            <div className="p-3.5 rounded-xl bg-surface-2 border border-blue-500/40 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input value={newCh.name} onChange={(e) => setNewCh({ ...newCh, name: e.target.value })} placeholder="渠道名称" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <select value={newCh.adapter} onChange={(e) => setNewCh({ ...newCh, adapter: e.target.value })} className="bg-surface border border-line rounded-lg px-3 py-2 text-xs">
                  <option value="openai_compat">OpenAI 兼容 (/v1/images/generations)</option>
                  <option value="xiadeng">虾登协议</option>
                  <option value="pipi">皮皮智绘协议</option>
                  <option value="magius">Magius 异步协议 (防超时 + 查余额)</option>
                  <option value="mengma">MengMa 猛犸协议 (锁定 1K)</option>
                  <option value="latent_moss">Latent MOSS-Image (异步队列)</option>
                </select>
                <input value={newCh.base_url} onChange={(e) => setNewCh({ ...newCh, base_url: e.target.value })} placeholder="Base URL（含 /v1）" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <input type="password" value={newCh.api_key} onChange={(e) => setNewCh({ ...newCh, api_key: e.target.value })} placeholder="API Key" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <input value={newCh.model_ids} onChange={(e) => setNewCh({ ...newCh, model_ids: e.target.value })} placeholder="模型 ID（逗号分隔）" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
                <input value={newCh.proxy_url} onChange={(e) => setNewCh({ ...newCh, proxy_url: e.target.value })} placeholder="可选代理（如 socks5://127.0.0.1:10808）" className="bg-surface border border-line rounded-lg px-3 py-2 text-xs" />
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setAddingCh(false)} className="px-3 py-1.5 rounded-lg bg-surface border border-line text-xs cursor-pointer">取消</button>
                <button onClick={createCh} className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer">确认添加</button>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {bundle.image_channels.map((c) => {
              const d = chDrafts[c.id] || {};
              const tr = testResults[c.id];
              const q = quotas[c.id];
              return (
                <div key={c.id} className="p-3.5 rounded-xl bg-surface-2/70 border border-line space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!!d.enabled}
                        onChange={(e) => setChDrafts({ ...chDrafts, [c.id]: { ...d, enabled: e.target.checked } })}
                        className="accent-blue-600"
                      />
                      <span className="text-xs font-semibold">{c.name}</span>
                      <span className="text-[11px] px-2 py-0.5 rounded bg-surface border border-line text-muted font-mono">{c.adapter}</span>
                      <span className="text-[11px] text-muted">{c.models.length} 模型</span>
                      {q && (
                        <span
                          title={q.detail || q.label}
                          className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full border font-medium ${quotaBadgeClass(q.status)}`}
                        >
                          <Wallet className="w-3 h-3" />
                          {q.label}
                        </span>
                      )}
                      {c.has_key && <span className="text-[11px] text-emerald-400 font-mono">{c.api_key_masked}</span>}
                      {c.expires_at && <span className="text-[11px] text-amber-400">到期 {c.expires_at.slice(0, 16)}</span>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button onClick={() => testCh(c.id)} disabled={testingId === c.id} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface border border-line text-xs hover:border-blue-500/50 cursor-pointer">
                        {testingId === c.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plug className="w-3 h-3" />} 零消耗探活
                      </button>
                      <button onClick={() => saveCh(c)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer">
                        <Save className="w-3 h-3" /> 保存
                      </button>
                      <button
                        onClick={async () => {
                          if (!confirm(`删除生图渠道 ${c.name}？`)) return;
                          await apiJson(`/api/image-channels/${c.id}`, { method: 'DELETE' });
                          await onReload();
                        }}
                        className="p-1.5 rounded-lg text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {c.note && <div className="text-[11px] text-muted">{c.note}</div>}
                  {tr && (
                    <div className={`text-[11px] px-2.5 py-1 rounded-lg ${tr.ok ? 'bg-emerald-500/12 text-emerald-400' : 'bg-rose-500/12 text-rose-400'}`}>
                      {tr.msg}
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input value={d.base_url || ''} onChange={(e) => setChDrafts({ ...chDrafts, [c.id]: { ...d, base_url: e.target.value } })} placeholder="Base URL" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs font-mono" />
                    <input type="password" value={d.api_key || ''} onChange={(e) => setChDrafts({ ...chDrafts, [c.id]: { ...d, api_key: e.target.value } })} placeholder="留空不改原 Key，填入则替换" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs" />
                    <input value={d.proxy_url || ''} onChange={(e) => setChDrafts({ ...chDrafts, [c.id]: { ...d, proxy_url: e.target.value } })} placeholder="代理 URL（可选，留空直连）" className="bg-surface border border-line rounded-lg px-2.5 py-1.5 text-xs" />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* SECTION 3: Storage & Beauty Rules */}
        <section className="bg-surface border border-line rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-line">
            <HardDrive className="w-4 h-4 text-blue-500" />
            <h2 className="text-sm font-semibold">画廊 WebP 存储策略与美感红线</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-muted mb-1">WebP 保存质量（默认 90，肉眼无损）</label>
              <input
                type="number"
                min={60}
                max={98}
                value={globalSettings.webp_quality || '90'}
                onChange={(e) => setGlobalSettings({ ...globalSettings, webp_quality: e.target.value })}
                className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] text-muted mb-1">画廊磁盘配额上限（MB，建议 ≤3500）</label>
              <input
                type="number"
                min={300}
                max={4000}
                value={globalSettings.gallery_quota_mb || '3500'}
                onChange={(e) => setGlobalSettings({ ...globalSettings, gallery_quota_mb: e.target.value })}
                className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs"
              />
            </div>
            <div className="flex items-end">
              <label className="w-full bg-surface-2 border border-line rounded-xl px-3 py-2 text-xs inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={globalSettings.apply_beauty_clean !== '0'}
                  onChange={(e) => setGlobalSettings({ ...globalSettings, apply_beauty_clean: e.target.checked ? '1' : '0' })}
                  className="accent-blue-600"
                />
                自动清洗胶片/颗粒/毛孔/复古词
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="text-xs text-muted">
              当前画廊占用：<strong className="text-primary">{bundle.storage.used_mb} MB</strong> / {bundle.storage.quota_mb} MB（共 {bundle.storage.file_count} 张 WebP）
            </div>
            <button
              onClick={saveGlobal}
              disabled={savingGlobal}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 cursor-pointer disabled:opacity-50"
            >
              {savingGlobal ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              保存全局设置与专家系统词
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
