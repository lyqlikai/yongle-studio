import React from 'react';
import { ExternalLink, Compass, Sparkles, Layers } from 'lucide-react';
import { OFFICIAL_SITES } from '../api';

interface Props {
  notify: (msg: string) => void;
}

export default function SitesPage({ notify: _notify }: Props) {
  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-5 pb-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-blue-500" />
              <h1 className="text-base font-bold tracking-tight">官方生图站直达</h1>
            </div>
            <p className="text-xs text-muted">
              按常用顺序列出各生图平台官方网页入口及可用模型简介，点击即可新标签页直达官方创作台生图或签到领积分。
            </p>
          </div>
          <span className="text-[11px] px-2.5 py-1 rounded-full bg-surface border border-line text-muted">
            共 {OFFICIAL_SITES.length} 个官方站点
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {OFFICIAL_SITES.map((site, idx) => (
            <div
              key={site.id}
              className="group bg-surface border border-line hover:border-blue-500/45 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-6 h-6 shrink-0 rounded-lg bg-blue-500/12 border border-blue-500/25 text-blue-400 text-xs font-bold flex items-center justify-center">
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold truncate">{site.name}</h2>
                      <div className="text-[11px] text-muted font-mono truncate">{site.domain}</div>
                    </div>
                  </div>
                  <span className="shrink-0 text-[10.5px] px-2 py-0.5 rounded-full bg-surface-2 border border-line text-muted">
                    {site.highlight}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Layers className="w-3 h-3 text-blue-400 shrink-0" />
                  {site.models.map((m) => (
                    <span
                      key={m}
                      className="text-[11px] px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-400 border border-blue-500/20 font-medium"
                    >
                      {m}
                    </span>
                  ))}
                </div>

                <p className="text-xs text-muted leading-relaxed">{site.summary}</p>
              </div>

              <div className="pt-2 border-t border-line flex items-center justify-between gap-2">
                <span className="text-[11px] text-muted truncate font-mono">{site.url}</span>
                <a
                  href={site.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  前往官网生图
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
