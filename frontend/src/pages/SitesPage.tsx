import React from 'react';
import { ExternalLink, Compass, Sparkles, Layers, Star, CheckCircle2, ArrowUpRight } from 'lucide-react';
import { OFFICIAL_SITES } from '../api';

interface Props {
  notify: (msg: string) => void;
}

export default function SitesPage({ notify: _notify }: Props) {
  const webOnlySites = OFFICIAL_SITES.filter((s) => !s.inWorkbench);
  const workbenchSites = OFFICIAL_SITES.filter((s) => s.inWorkbench);

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6 pb-10">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-blue-500" />
              <h1 className="text-base font-bold tracking-tight">官方生图站直达</h1>
            </div>
            <p className="text-xs text-muted">
              收录全部官方网页生图入口及可用模型简介；顶部重点高亮展示未接入工作台的官网专属站，下方覆盖工作台全部 7 个生图渠道的官方网站。
            </p>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/40 text-amber-600 dark:text-amber-300 font-semibold">
              官网专属 {webOnlySites.length} 站
            </span>
            <span className="px-2.5 py-1 rounded-full bg-surface border border-line text-muted">
              工作台渠道官网 {workbenchSites.length} 站
            </span>
          </div>
        </div>

        {/* FEATURED SECTION: Web-only official sites (NOT in workbench) */}
        <section className="rounded-3xl p-4 sm:p-5 bg-gradient-to-br from-amber-500/14 via-orange-500/8 to-blue-500/10 border-2 border-amber-500/50 shadow-lg shadow-amber-500/10 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white flex items-center justify-center shadow-sm">
                <Star className="w-4 h-4 fill-white/30" />
              </span>
              <div>
                <h2 className="text-sm sm:text-base font-bold text-primary flex flex-wrap items-center gap-2">
                  官网专属直达（未接入工作台）
                  <span className="text-[10.5px] px-2.5 py-0.5 rounded-full bg-amber-500 text-gray-950 font-bold">
                    重点推荐 · 仅官网可用
                  </span>
                </h2>
                <p className="text-[11px] text-muted mt-0.5">
                  以下生图站未配置在工作台 API 渠道中，请直接前往官网体验独享模型与网页功能
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {webOnlySites.map((site, idx) => (
              <div
                key={site.id}
                className="group relative bg-surface/95 border-2 border-amber-500/40 hover:border-amber-400 rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-3.5 shadow-md transition"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-8 h-8 shrink-0 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white text-sm font-bold flex items-center justify-center shadow-sm">
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-bold truncate">{site.name}</h3>
                          <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/40 font-semibold">
                            仅限官网
                          </span>
                        </div>
                        <div className="text-xs text-muted font-mono truncate">{site.domain}</div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                    {site.models.map((m) => (
                      <span
                        key={m}
                        className="text-[11px] px-2.5 py-0.5 rounded-lg bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/35 font-semibold"
                      >
                        {m}
                      </span>
                    ))}
                  </div>

                  <p className="text-xs text-primary/85 leading-relaxed">{site.summary}</p>
                </div>

                <div className="pt-3 border-t border-amber-500/25 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-muted truncate font-mono">{site.url}</span>
                  <a
                    href={site.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-gray-950 text-xs font-bold shadow-sm transition"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    立即前往官网生图
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* WORKBENCH CHANNELS OFFICIAL SITES */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-500" />
              <h2 className="text-sm font-semibold">工作台已接入渠道 · 官方网站全收录（{workbenchSites.length} 站）</h2>
              <span className="text-[11px] text-muted">（可前往官网签到、查额、续期 Key 或使用网页端功能）</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {workbenchSites.map((site, idx) => (
              <div
                key={site.id}
                className="group bg-surface border border-line hover:border-blue-500/45 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-6 h-6 shrink-0 rounded-lg bg-blue-500/12 border border-blue-500/25 text-blue-500 dark:text-blue-400 text-xs font-bold flex items-center justify-center">
                        {webOnlySites.length + idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <h3 className="text-sm font-semibold truncate">{site.name}</h3>
                          <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                            已接入工作台
                          </span>
                        </div>
                        <div className="text-[11px] text-muted font-mono truncate">{site.domain}</div>
                      </div>
                    </div>
                    <span className="shrink-0 text-[10.5px] px-2 py-0.5 rounded-full bg-surface-2 border border-line text-muted">
                      {site.highlight}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Layers className="w-3 h-3 text-blue-500 dark:text-blue-400 shrink-0" />
                    {site.models.map((m) => (
                      <span
                        key={m}
                        className="text-[11px] px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 font-medium"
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
                    className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-2 hover:bg-blue-600 border border-line hover:border-blue-500 text-primary hover:text-white text-xs font-medium transition"
                  >
                    前往官网
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
