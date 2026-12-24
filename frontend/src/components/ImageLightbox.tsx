import React, { useEffect, useRef, useState } from 'react';
import {
  X, Download, Copy, Star, Sparkles, ImagePlus, Search, Trash2, RotateCcw,
  Info, ZoomIn, ZoomOut, RotateCw,
} from 'lucide-react';
import { apiJson, copyText, formatBytes, formatTime, GalleryItem, StorageUsage } from '../api';

interface Props {
  item: GalleryItem | null;
  onClose: () => void;
  onItemUpdated?: (item: GalleryItem) => void;
  onItemDeleted?: (id: string, storage?: StorageUsage) => void;
  onItemRestored?: (id: string) => void;
  onRemix: (item: GalleryItem) => void;
  onUseAsRef: (item: GalleryItem) => void;
  onSendToReverse: (item: GalleryItem) => void;
  notify: (msg: string) => void;
}

export default function ImageLightbox({
  item,
  onClose,
  onItemUpdated,
  onItemDeleted,
  onItemRestored,
  onRemix,
  onUseAsRef,
  onSendToReverse,
  notify,
}: Props) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [showChrome, setShowChrome] = useState(true);
  const [showInfo, setShowInfo] = useState(false);

  // Gesture refs
  const pinchStartDist = useRef<number | null>(null);
  const pinchStartScale = useRef<number>(1);
  const dragStart = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const mouseDragging = useRef(false);
  const lastTapRef = useRef<number>(0);
  const singleTapTimer = useRef<number | null>(null);
  const movedRef = useRef(false);

  // Reset transform when switching item
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setShowChrome(true);
    setShowInfo(false);
  }, [item?.id]);

  // Keyboard shortcuts & body scroll lock
  useEffect(() => {
    if (!item) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showInfo) setShowInfo(false);
        else onClose();
      } else if (e.key === '+' || e.key === '=') {
        setScale((s) => Math.min(4, +(s + 0.5).toFixed(2)));
      } else if (e.key === '-') {
        setScale((s) => {
          const next = Math.max(1, +(s - 0.5).toFixed(2));
          if (next === 1) setOffset({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0') {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [item, showInfo, onClose]);

  if (!item) return null;

  const resetZoom = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const stepZoom = (delta: number) => {
    setScale((prev) => {
      const next = Math.max(1, Math.min(4, +(prev + delta).toFixed(2)));
      if (next <= 1.01) {
        setOffset({ x: 0, y: 0 });
        return 1;
      }
      return next;
    });
  };

  const toggleDoubleZoom = () => {
    if (scale > 1.15) {
      resetZoom();
    } else {
      setScale(2.4);
      setOffset({ x: 0, y: 0 });
    }
  };

  const getTouchDist = (t1: React.Touch, t2: React.Touch) =>
    Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

  const handleTouchStart = (e: React.TouchEvent) => {
    movedRef.current = false;
    if (e.touches.length === 2) {
      pinchStartDist.current = getTouchDist(e.touches[0], e.touches[1]);
      pinchStartScale.current = scale;
      dragStart.current = null;
    } else if (e.touches.length === 1 && scale > 1.02) {
      dragStart.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        ox: offset.x,
        oy: offset.y,
      };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDist.current) {
      movedRef.current = true;
      const dist = getTouchDist(e.touches[0], e.touches[1]);
      const next = Math.max(1, Math.min(4, +(pinchStartScale.current * (dist / pinchStartDist.current)).toFixed(2)));
      setScale(next);
      if (next <= 1.02) setOffset({ x: 0, y: 0 });
    } else if (e.touches.length === 1 && dragStart.current && scale > 1.02) {
      const dx = e.touches[0].clientX - dragStart.current.x;
      const dy = e.touches[0].clientY - dragStart.current.y;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) movedRef.current = true;
      setOffset({ x: dragStart.current.ox + dx, y: dragStart.current.oy + dy });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) pinchStartDist.current = null;
    if (e.touches.length === 0) {
      dragStart.current = null;
      if (!movedRef.current) {
        const now = Date.now();
        if (now - lastTapRef.current < 280) {
          if (singleTapTimer.current) {
            window.clearTimeout(singleTapTimer.current);
            singleTapTimer.current = null;
          }
          toggleDoubleZoom();
          lastTapRef.current = 0;
        } else {
          lastTapRef.current = now;
          singleTapTimer.current = window.setTimeout(() => {
            setShowChrome((v) => !v);
            singleTapTimer.current = null;
          }, 290);
        }
      }
    }
  };

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 0.35 : -0.35);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || scale <= 1.02) return;
    mouseDragging.current = true;
    movedRef.current = false;
    dragStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!mouseDragging.current || !dragStart.current) return;
    const dx = e.clientX - dragStart.current.x;
    const dy = e.clientY - dragStart.current.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) movedRef.current = true;
    setOffset({ x: dragStart.current.ox + dx, y: dragStart.current.oy + dy });
  };

  const handleMouseUp = () => {
    mouseDragging.current = false;
    dragStart.current = null;
  };

  const toggleFav = async () => {
    try {
      const updated = await apiJson<GalleryItem>(`/api/gallery/${item.id}/favorite`, {
        method: 'POST',
        body: JSON.stringify({ favorite: !item.favorite }),
      });
      onItemUpdated?.(updated);
      notify(updated.favorite ? '已收藏' : '已取消收藏');
    } catch (e: any) {
      notify(e.message);
    }
  };

  const handleDelete = async (permanent = false) => {
    if (permanent && !confirm('永久删除后将释放磁盘空间且无法恢复，确认吗？')) return;
    try {
      const r = await apiJson<{ storage: StorageUsage }>(
        `/api/gallery/${item.id}?permanent=${permanent ? 'true' : 'false'}`,
        { method: 'DELETE' }
      );
      notify(permanent ? '已永久删除并释放空间' : '已移入回收站');
      onItemDeleted?.(item.id, r.storage);
      onClose();
    } catch (e: any) {
      notify(e.message);
    }
  };

  const handleRestore = async () => {
    try {
      await apiJson(`/api/gallery/${item.id}/restore`, { method: 'POST' });
      notify('已从回收站恢复');
      onItemRestored?.(item.id);
      onClose();
    } catch (e: any) {
      notify(e.message);
    }
  };

  const renderDetailsContent = () => (
    <div className="flex flex-col gap-3">
      <div className="text-xs space-y-1.5 bg-surface-2 rounded-xl p-3 border border-line">
        <div className="flex justify-between gap-2"><span className="text-muted">渠道</span><span className="text-right">{item.channel_name}</span></div>
        <div className="flex justify-between gap-2"><span className="text-muted">模型</span><span className="font-mono text-right">{item.model}</span></div>
        <div className="flex justify-between gap-2"><span className="text-muted">尺寸</span><span>{item.width}×{item.height}{item.size ? ` (${item.size})` : ''}</span></div>
        {item.params?.steps && (
          <div className="flex justify-between gap-2">
            <span className="text-muted">步数 / 采样</span>
            <span className="font-mono">{item.params.steps}步 · {item.params.sampler || 'euler'}/{item.params.scheduler || 'moss'}</span>
          </div>
        )}
        {item.params?.seed !== undefined && item.params?.seed !== '' && (
          <div className="flex justify-between gap-2"><span className="text-muted">Seed</span><span className="font-mono">{item.params.seed}</span></div>
        )}
        <div className="flex justify-between gap-2"><span className="text-muted">体积 / 耗时</span><span>{formatBytes(item.bytes)} · {(item.duration_ms / 1000).toFixed(1)}s</span></div>
        <div className="flex justify-between gap-2"><span className="text-muted">时间</span><span>{formatTime(item.created_at)}</span></div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted font-medium">完整提示词</span>
          <button
            onClick={async () => {
              await copyText(item.prompt);
              notify('已复制提示词');
            }}
            className="text-blue-500 hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <Copy className="w-3 h-3" /> 复制
          </button>
        </div>
        <div className="text-xs bg-surface-2 border border-line rounded-xl p-2.5 max-h-40 overflow-y-auto leading-relaxed whitespace-pre-wrap select-text">
          {item.prompt}
        </div>
      </div>

      <div className="space-y-2 pt-1">
        {!item.deleted_at ? (
          <>
            <button
              onClick={() => {
                onRemix(item);
                onClose();
              }}
              className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" /> 同款参数再画一张
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => {
                  onUseAsRef(item);
                  onClose();
                }}
                className="py-2 rounded-xl bg-surface-2 border border-line text-xs flex items-center justify-center gap-1 hover:border-blue-500/50 cursor-pointer"
              >
                <ImagePlus className="w-3.5 h-3.5" /> 用作参考图
              </button>
              <button
                onClick={() => {
                  onSendToReverse(item);
                  onClose();
                }}
                className="py-2 rounded-xl bg-surface-2 border border-line text-xs flex items-center justify-center gap-1 hover:border-blue-500/50 cursor-pointer"
              >
                <Search className="w-3.5 h-3.5" /> 送去反推
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={`${item.image_url}?download=true`}
                download={`${item.id}.webp`}
                className="py-2 rounded-xl bg-surface-2 border border-line text-xs flex items-center justify-center gap-1 hover:text-primary"
              >
                <Download className="w-3.5 h-3.5" /> 下载原图
              </a>
              <button
                onClick={() => handleDelete(false)}
                className="py-2 rounded-xl bg-surface-2 border border-line text-xs text-rose-400 flex items-center justify-center gap-1 hover:border-rose-500/40 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> 移入回收站
              </button>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleRestore}
              className="py-2.5 rounded-xl bg-blue-600 text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" /> 恢复作品
            </button>
            <button
              onClick={() => handleDelete(true)}
              className="py-2.5 rounded-xl bg-rose-600 text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> 永久删除
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col lg:flex-row select-none h-[100dvh] w-screen overflow-hidden">
      {/* FULLSCREEN IMAGE STAGE (100% max size on mobile & desktop) */}
      <div
        className="relative flex-1 min-w-0 min-h-0 bg-black flex items-center justify-center overflow-hidden touch-none"
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onClick={(e) => {
          // Desktop single-click toggles chrome when not dragging
          if (e.detail === 1 && !movedRef.current && window.matchMedia('(pointer: fine)').matches) {
            setShowChrome((v) => !v);
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          toggleDoubleZoom();
        }}
      >
        <img
          src={item.image_url}
          alt={item.prompt.slice(0, 40)}
          draggable={false}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
            transition: mouseDragging.current || pinchStartDist.current ? 'none' : 'transform 160ms ease-out',
          }}
          className={`w-full h-full object-contain will-change-transform ${
            scale > 1.02 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
          }`}
        />

        {/* TOP FLOATING BAR (doesn't steal image area; fades out in pure view) */}
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 top-0 px-3 py-2.5 sm:px-4 sm:py-3 bg-gradient-to-b from-black/75 via-black/35 to-transparent flex items-center justify-between gap-2 transition-opacity duration-200 ${
            showChrome ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md border border-white/15 text-[11px] text-white/90 font-mono truncate">
              {item.width}×{item.height} · {formatBytes(item.bytes)}
            </span>
            {scale > 1.05 && (
              <button
                onClick={resetZoom}
                title="重置缩放"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-blue-600/90 text-white text-[11px] font-mono cursor-pointer"
              >
                {scale.toFixed(1)}×
                <RotateCw className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => stepZoom(-0.5)}
              disabled={scale <= 1}
              title="缩小"
              className="hidden sm:flex w-10 h-10 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white items-center justify-center cursor-pointer disabled:opacity-35"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              onClick={() => stepZoom(0.5)}
              disabled={scale >= 4}
              title="放大"
              className="hidden sm:flex w-10 h-10 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white items-center justify-center cursor-pointer disabled:opacity-35"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              onClick={() => setShowInfo((v) => !v)}
              title="作品详情与参数"
              className={`w-10 h-10 rounded-full backdrop-blur-md border flex items-center justify-center cursor-pointer transition ${
                showInfo
                  ? 'bg-blue-600 border-blue-400 text-white'
                  : 'bg-black/55 hover:bg-black/80 border-white/15 text-white'
              }`}
            >
              <Info className="w-4 h-4" />
            </button>
            <a
              href={`${item.image_url}?download=true`}
              download={`${item.id}.webp`}
              title="下载原图"
              className="w-10 h-10 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white flex items-center justify-center"
            >
              <Download className="w-4 h-4" />
            </a>
            <button
              onClick={onClose}
              title="关闭 (Esc)"
              className="w-10 h-10 rounded-full bg-black/65 hover:bg-black/90 backdrop-blur-md border border-white/20 text-white flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* BOTTOM FLOATING QUICK ACTION BAR */}
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute inset-x-0 bottom-0 px-3 pt-6 pb-3 sm:pb-4 pb-safe bg-gradient-to-t from-black/80 via-black/40 to-transparent flex flex-col items-center gap-2 transition-opacity duration-200 ${
            showChrome && !showInfo ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
            <button
              onClick={toggleFav}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-full backdrop-blur-md border text-xs font-medium cursor-pointer transition ${
                item.favorite
                  ? 'bg-amber-500/90 border-amber-400 text-white'
                  : 'bg-black/55 hover:bg-black/80 border-white/15 text-white'
              }`}
            >
              <Star className="w-3.5 h-3.5" fill={item.favorite ? 'currentColor' : 'none'} />
              <span>{item.favorite ? '已收藏' : '收藏'}</span>
            </button>
            <button
              onClick={async () => {
                await copyText(item.prompt);
                notify('已复制提示词');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white text-xs font-medium cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>复制词</span>
            </button>
            {!item.deleted_at && (
              <>
                <button
                  onClick={() => {
                    onRemix(item);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-blue-600/90 hover:bg-blue-500 backdrop-blur-md border border-blue-400/50 text-white text-xs font-medium cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>同款</span>
                </button>
                <button
                  onClick={() => {
                    onUseAsRef(item);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white text-xs font-medium cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>参考图</span>
                </button>
                <button
                  onClick={() => {
                    onSendToReverse(item);
                    onClose();
                  }}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white text-xs font-medium cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>反推</span>
                </button>
              </>
            )}
            <button
              onClick={() => setShowInfo(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full bg-black/55 hover:bg-black/80 backdrop-blur-md border border-white/15 text-white text-xs font-medium cursor-pointer"
            >
              <Info className="w-3.5 h-3.5" />
              <span>详情</span>
            </button>
          </div>
          <div className="text-[10px] text-white/50">
            单击隐藏栏纯享全屏 · 双击 / 双指捏合放大细节
          </div>
        </div>
      </div>

      {/* DETAILS DRAWER: Mobile bottom sheet / Desktop collapsible right panel (collapsed by default so image is MAX size!) */}
      {showInfo && (
        <>
          {/* Mobile backdrop for bottom sheet */}
          <div
            onClick={() => setShowInfo(false)}
            className="lg:hidden fixed inset-0 bg-black/45 z-10"
          />
          <aside
            onClick={(e) => e.stopPropagation()}
            className="fixed lg:static inset-x-0 bottom-0 lg:inset-auto z-20 w-full lg:w-88 max-h-[78dvh] lg:max-h-full bg-surface text-primary border-t lg:border-t-0 lg:border-l border-line rounded-t-3xl lg:rounded-none p-4 pb-safe overflow-y-auto flex flex-col gap-3 shadow-2xl"
          >
            <div className="flex items-center justify-between pb-1 border-b border-line">
              <strong className="text-sm">作品详情</strong>
              <div className="flex items-center gap-2">
                <button
                  onClick={toggleFav}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border cursor-pointer ${
                    item.favorite
                      ? 'bg-amber-500/15 border-amber-500/40 text-amber-400'
                      : 'bg-surface-2 border-line text-muted'
                  }`}
                >
                  <Star className="w-3.5 h-3.5" fill={item.favorite ? 'currentColor' : 'none'} />
                  {item.favorite ? '已收藏' : '收藏'}
                </button>
                <button
                  onClick={() => setShowInfo(false)}
                  className="p-1.5 rounded-lg bg-surface-2 border border-line text-muted hover:text-primary cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            {renderDetailsContent()}
          </aside>
        </>
      )}
    </div>
  );
}
