import React, { useCallback, useEffect, useState } from 'react';
import {
  Sparkles, Search, BookOpen, Images, Compass, Settings, Sun, Moon, HardDrive,
} from 'lucide-react';
import {
  apiJson, ChannelQuota, DadianSummary, GalleryItem, SettingsBundle, StorageUsage,
} from './api';
import StudioPage, { StudioPrefill } from './pages/StudioPage';
import ReversePage from './pages/ReversePage';
import DadianPage from './pages/DadianPage';
import GalleryPage from './pages/GalleryPage';
import SitesPage from './pages/SitesPage';
import SettingsPage from './pages/SettingsPage';
import ImageLightbox from './components/ImageLightbox';

type TabId = 'studio' | 'reverse' | 'dadian' | 'gallery' | 'sites' | 'settings';

const NAV_ITEMS: { id: TabId; label: string; short: string; icon: React.ComponentType<any> }[] = [
  { id: 'studio', label: '创作台', short: '创作', icon: Sparkles },
  { id: 'reverse', label: '反推工坊', short: '反推', icon: Search },
  { id: 'dadian', label: '永乐大典', short: '大典', icon: BookOpen },
  { id: 'gallery', label: '画廊', short: '画廊', icon: Images },
  { id: 'sites', label: '官方画站', short: '画站', icon: Compass },
  { id: 'settings', label: '设置', short: '设置', icon: Settings },
];

export default function App() {
  const [tab, setTab] = useState<TabId>('studio');
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return (localStorage.getItem('yongle:theme') || 'dark') === 'dark';
    } catch {
      return true;
    }
  });
  const [userEmail, setUserEmail] = useState('');
  const [bundle, setBundle] = useState<SettingsBundle | null>(null);
  const [quotas, setQuotas] = useState<Record<string, ChannelQuota>>({});
  const [quotasLoading, setQuotasLoading] = useState(false);
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [dadianSummary, setDadianSummary] = useState<DadianSummary | null>(null);
  const [galleryRefresh, setGalleryRefresh] = useState(0);
  const [selectedGallery, setSelectedGallery] = useState<GalleryItem | null>(null);
  const [studioPrefill, setStudioPrefill] = useState<StudioPrefill | null>(null);
  const [reverseGalleryId, setReverseGalleryId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const notify = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  const toggleTheme = () => {
    setDark((prev) => {
      const next = !prev;
      document.documentElement.classList.toggle('dark', next);
      document.documentElement.style.colorScheme = next ? 'dark' : 'light';
      try {
        localStorage.setItem('yongle:theme', next ? 'dark' : 'light');
      } catch {}
      return next;
    });
  };

  const loadQuotas = useCallback(async (force: boolean = false) => {
    setQuotasLoading(true);
    try {
      const r = await apiJson<{ quotas: Record<string, ChannelQuota> }>(
        `/api/image-channels/quotas${force ? '?force=true' : ''}`
      );
      setQuotas(r.quotas || {});
    } catch {
      // 额度接口异常不影响主流程
    } finally {
      setQuotasLoading(false);
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const b = await apiJson<SettingsBundle>('/api/settings');
      setBundle(b);
      setStorage(b.storage);
    } catch (e: any) {
      notify(e.message);
    }
  }, [notify]);

  const loadDadianSummary = useCallback(async () => {
    try {
      const s = await apiJson<DadianSummary>('/api/dadian/summary');
      setDadianSummary(s);
    } catch {}
  }, []);

  useEffect(() => {
    apiJson<{ email: string; storage: StorageUsage }>('/api/me')
      .then((r) => {
        setUserEmail(r.email);
        setStorage(r.storage);
      })
      .catch(() => {});
    loadSettings();
    loadDadianSummary();
    loadQuotas(false);
  }, [loadSettings, loadDadianSummary, loadQuotas]);

  const sendPromptToStudio = (prompt: string) => {
    setStudioPrefill({ prompt, nonce: Date.now() });
    setTab('studio');
  };

  const handleRemix = (item: GalleryItem) => {
    setStudioPrefill({
      prompt: item.prompt,
      negative_prompt: item.negative_prompt,
      channel_id: item.channel_id,
      model: item.model,
      size: item.size,
      resolution: item.resolution || '1k',
      steps: item.params?.steps ?? undefined,
      seed: item.params?.seed !== undefined && item.params?.seed !== null ? String(item.params.seed) : '',
      nsfw: item.nsfw,
      nonce: Date.now(),
    });
    setTab('studio');
  };

  const handleUseAsRef = (item: GalleryItem) => {
    setStudioPrefill({ refGalleryItem: item, nonce: Date.now() });
    setTab('studio');
    notify('已将该图添加为参考图');
  };

  const handleSendToReverse = (item: GalleryItem) => {
    setReverseGalleryId(item.id);
    setTab('reverse');
  };

  return (
    <div className="h-full flex flex-col bg-app text-primary">
      {/* Top navigation bar */}
      <header className="h-13 shrink-0 px-3.5 sm:px-5 border-b border-line bg-surface flex items-center justify-between gap-3">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2 select-none">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
            <span className="font-bold text-sm tracking-tight">永乐画坊</span>
          </div>

          {/* Desktop nav tabs */}
          <nav className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    active
                      ? 'bg-surface-3 text-primary'
                      : 'text-muted hover:text-primary hover:bg-surface-2'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2 text-xs">
          {storage && (
            <button
              onClick={() => setTab('gallery')}
              title="画廊本地存储配额"
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] cursor-pointer ${
                storage.percent >= 85
                  ? 'bg-amber-500/12 border-amber-500/35 text-amber-400'
                  : 'bg-surface-2 border-line text-muted'
              }`}
            >
              <HardDrive className="w-3 h-3" />
              {storage.used_mb} / {storage.quota_mb} MB
            </button>
          )}
          <button
            onClick={toggleTheme}
            title="切换浅色/深色主题"
            className="p-2 rounded-lg bg-surface-2 border border-line text-muted hover:text-primary cursor-pointer"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
          {userEmail && (
            <span className="hidden lg:inline text-[11px] text-muted px-2.5 py-1 rounded-full bg-surface-2 border border-line">
              {userEmail}
            </span>
          )}
        </div>
      </header>

      {/* Main page content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {tab === 'studio' && (
          <StudioPage
            llmProviders={bundle?.llm_providers || []}
            imageChannels={bundle?.image_channels || []}
            quotas={quotas}
            quotasLoading={quotasLoading}
            onRefreshQuotas={() => loadQuotas(true)}
            settings={bundle?.settings || {}}
            dadianSummary={dadianSummary}
            prefill={studioPrefill}
            onJobSucceeded={() => {
              setGalleryRefresh((n) => n + 1);
              loadQuotas(true);
            }}
            onOpenGalleryItem={(item) => {
              // 留在当前生图台直接全屏查看大图，关闭后不跳转画廊
              setSelectedGallery(item);
            }}
            onOpenSites={() => setTab('sites')}
            notify={notify}
          />
        )}
        {tab === 'reverse' && (
          <ReversePage
            llmProviders={bundle?.llm_providers || []}
            settings={bundle?.settings || {}}
            initialGalleryId={reverseGalleryId}
            onClearInitialGallery={() => setReverseGalleryId(null)}
            onSendToStudio={sendPromptToStudio}
            onDadianChanged={loadDadianSummary}
            notify={notify}
          />
        )}
        {tab === 'dadian' && (
          <DadianPage
            summary={dadianSummary}
            onRefreshSummary={loadDadianSummary}
            onSendToStudio={sendPromptToStudio}
            notify={notify}
          />
        )}
        {tab === 'gallery' && (
          <GalleryPage
            imageChannels={bundle?.image_channels || []}
            refreshKey={galleryRefresh}
            selectedItem={selectedGallery}
            onSelectItem={setSelectedGallery}
            onRemix={handleRemix}
            onUseAsRef={handleUseAsRef}
            onSendToReverse={handleSendToReverse}
            onStorageChange={setStorage}
            notify={notify}
          />
        )}
        {tab === 'sites' && <SitesPage notify={notify} />}
        {tab === 'settings' && (
          <SettingsPage
            bundle={bundle}
            quotas={quotas}
            quotasLoading={quotasLoading}
            onRefreshQuotas={() => loadQuotas(true)}
            onReload={async () => {
              await loadSettings();
              await loadQuotas(true);
            }}
            notify={notify}
          />
        )}
      </div>

      {/* Mobile bottom navigation bar (44px+ touch targets) */}
      <nav className="md:hidden shrink-0 border-t border-line bg-surface grid grid-cols-6 pt-1.5 pb-safe">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 min-h-[46px] text-[10.5px] transition ${
                active ? 'text-blue-500 font-semibold' : 'text-muted'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{item.short}</span>
            </button>
          );
        })}
      </nav>

      {/* Global Fullscreen Image Lightbox (stays on current tab on close) */}
      <ImageLightbox
        item={selectedGallery}
        onClose={() => setSelectedGallery(null)}
        onItemUpdated={(updated) => {
          setSelectedGallery(updated);
          setGalleryRefresh((n) => n + 1);
        }}
        onItemDeleted={(_id, nextStorage) => {
          if (nextStorage) setStorage(nextStorage);
          setGalleryRefresh((n) => n + 1);
        }}
        onItemRestored={() => {
          setGalleryRefresh((n) => n + 1);
        }}
        onRemix={handleRemix}
        onUseAsRef={handleUseAsRef}
        onSendToReverse={handleSendToReverse}
        notify={notify}
      />

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-gray-900/95 dark:bg-white text-white dark:text-gray-900 text-xs font-medium shadow-lg border border-white/10">
          {toast}
        </div>
      )}
    </div>
  );
}
