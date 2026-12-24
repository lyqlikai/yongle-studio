import React, { useEffect, useState } from 'react';
import {
  Star, Trash2, Search, HardDrive,
} from 'lucide-react';
import {
  apiJson, formatBytes,
  GalleryItem, ImageChannel, StorageUsage,
} from '../api';

interface Props {
  imageChannels: ImageChannel[];
  refreshKey: number;
  selectedItem: GalleryItem | null;
  onSelectItem: (item: GalleryItem | null) => void;
  onRemix: (item: GalleryItem) => void;
  onUseAsRef: (item: GalleryItem) => void;
  onSendToReverse: (item: GalleryItem) => void;
  onStorageChange: (s: StorageUsage) => void;
  notify: (msg: string) => void;
}

export default function GalleryPage({
  imageChannels,
  refreshKey,
  selectedItem,
  onSelectItem,
  onStorageChange,
  notify,
}: Props) {
  const [items, setItems] = useState<GalleryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [trashCount, setTrashCount] = useState(0);
  const [storage, setStorage] = useState<StorageUsage | null>(null);
  const [channelFilter, setChannelFilter] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [trashMode, setTrashMode] = useState(false);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);

  const loadGallery = async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ limit: '100' });
      if (channelFilter) p.set('channel_id', channelFilter);
      if (favOnly) p.set('favorite', 'true');
      if (trashMode) p.set('trash', 'true');
      if (q.trim()) p.set('q', q.trim());
      const r = await apiJson<{
        total: number;
        trash_count: number;
        storage: StorageUsage;
        items: GalleryItem[];
      }>(`/api/gallery?${p.toString()}`);
      setItems(r.items);
      setTotal(r.total);
      setTrashCount(r.trash_count);
      setStorage(r.storage);
      onStorageChange(r.storage);
    } catch (e: any) {
      notify(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadGallery();
  }, [channelFilter, favOnly, trashMode, refreshKey]);

  const toggleFav = async (item: GalleryItem) => {
    const updated = await apiJson<GalleryItem>(`/api/gallery/${item.id}/favorite`, {
      method: 'POST',
      body: JSON.stringify({ favorite: !item.favorite }),
    });
    setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
    if (selectedItem?.id === item.id) onSelectItem(updated);
  };

  const emptyTrash = async () => {
    if (!confirm('确认清空回收站并永久释放磁盘空间？')) return;
    const r = await apiJson<{ removed: number; storage: StorageUsage }>('/api/gallery/empty-trash', { method: 'POST' });
    setStorage(r.storage);
    onStorageChange(r.storage);
    notify(`已清理 ${r.removed} 张图片`);
    loadGallery();
  };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Filter bar */}
      <div className="px-4 py-3 border-b border-line bg-surface/60 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => { setTrashMode(false); setChannelFilter(''); setFavOnly(false); }}
            className={`px-3 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
              !trashMode && !channelFilter && !favOnly
                ? 'bg-blue-500/15 border-blue-500/40 text-blue-400 font-medium'
                : 'bg-surface-2 border-line text-muted'
            }`}
          >
            全部 ({total})
          </button>
          {imageChannels.map((c) => (
            <button
              key={c.id}
              onClick={() => { setTrashMode(false); setChannelFilter(channelFilter === c.id ? '' : c.id); }}
              className={`px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
                !trashMode && channelFilter === c.id
                  ? 'bg-blue-500/15 border-blue-500/40 text-blue-400 font-medium'
                  : 'bg-surface-2 border-line text-muted'
              }`}
            >
              {c.name}
            </button>
          ))}
          <button
            onClick={() => { setTrashMode(false); setFavOnly((v) => !v); }}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
              favOnly && !trashMode
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-400 font-medium'
                : 'bg-surface-2 border-line text-muted'
            }`}
          >
            <Star className="w-3.5 h-3.5" /> 收藏
          </button>
          <button
            onClick={() => setTrashMode((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
              trashMode
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-400 font-medium'
                : 'bg-surface-2 border-line text-muted'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" /> 回收站 ({trashCount})
          </button>
        </div>

        <div className="flex items-center gap-2 ml-auto w-full sm:w-auto">
          <div className="relative flex-1 sm:w-52">
            <Search className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadGallery()}
              placeholder="搜提示词或模型..."
              className="w-full bg-surface-2 border border-line rounded-lg pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:border-blue-500"
            />
          </div>
          {trashMode && trashCount > 0 && (
            <button onClick={emptyTrash} className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium cursor-pointer">
              清空回收站
            </button>
          )}
        </div>
      </div>

      {/* Storage bar if > 70% */}
      {storage && storage.percent >= 70 && (
        <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/25 flex items-center justify-between text-xs text-amber-400">
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5" />
            画廊已用 {storage.used_mb} / {storage.quota_mb} MB（{storage.percent}%），建议定期清理回收站或删除不需要的图片
          </span>
        </div>
      )}

      {/* Masonry / Responsive grid */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading && items.length === 0 && (
          <div className="py-16 text-center text-xs text-muted">加载画廊中...</div>
        )}
        {!loading && items.length === 0 && (
          <div className="py-16 text-center space-y-2 text-muted">
            <div className="text-sm font-medium text-primary">{trashMode ? '回收站空空如也' : '画廊还是空的'}</div>
            <p className="text-xs">去「创作台」生成你的第一张作品，它会自动以高画质 WebP 存入这里~</p>
          </div>
        )}

        <div className="columns-2 sm:columns-3 lg:columns-4 xl:columns-5 gap-3 space-y-3">
          {items.map((item) => (
            <div
              key={item.id}
              onClick={() => onSelectItem(item)}
              className="break-inside-avoid group relative rounded-2xl overflow-hidden bg-surface border border-line hover:border-blue-500/50 transition cursor-pointer"
            >
              <img
                src={item.thumb_url}
                alt={item.prompt.slice(0, 40)}
                loading="lazy"
                className="w-full h-auto block object-cover"
              />
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFav(item);
                }}
                className={`absolute top-2 right-2 p-1.5 rounded-full backdrop-blur-sm transition cursor-pointer ${
                  item.favorite ? 'bg-amber-500/90 text-white' : 'bg-black/45 text-white/80 opacity-0 group-hover:opacity-100'
                }`}
              >
                <Star className="w-3.5 h-3.5" fill={item.favorite ? 'currentColor' : 'none'} />
              </button>
              <div className="p-2.5 space-y-1">
                <p className="text-[11px] text-primary line-clamp-2 leading-snug">{item.prompt}</p>
                <div className="flex items-center justify-between text-[10px] text-muted">
                  <span className="truncate">{item.channel_name} · {item.model}</span>
                  <span className="shrink-0">{formatBytes(item.bytes)}</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
