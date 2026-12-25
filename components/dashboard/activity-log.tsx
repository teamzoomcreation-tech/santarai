"use client"

import Link from "next/link"
import { useDashboardStore } from "@/lib/store"
import { Terminal } from "lucide-react"
import { useLanguage } from "@/components/providers/LanguageProvider"
import { translations } from "@/lib/i18n"
import type { LiveWorkroomEvent } from "@/app/api/hq/live-state/route"

interface ActivityLogPanelProps {
  liveFeed?: LiveWorkroomEvent[]
}

export function ActivityLogPanel({ liveFeed = [] }: ActivityLogPanelProps) {
  const { currentLang } = useLanguage()
  const t = translations[currentLang] ?? translations.fr
  const logs = useDashboardStore((s) => s.logs)

  const getSourceColor = (type: string) => {
    if (type === "success" || type === "deliverable" || type === "task_done") return "text-emerald-400"
    if (type === "warning" || type === "approval") return "text-amber-400"
    if (type === "error") return "text-red-400"
    if (type === "boardroom") return "text-indigo-400"
    if (type === "routine") return "text-purple-400"
    return "text-cyan-400"
  }

  const combined = [
    ...liveFeed.map((ev) => ({
      id: ev.id,
      time: new Date(ev.timestamp).toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
      }),
      source: ev.agentName,
      message: `${ev.title} — ${ev.detail}`,
      type: ev.type,
      href: ev.href ?? (ev.projectId ? `/dashboard/projects/${ev.projectId}` : null),
    })),
    ...logs.slice(0, 10).map((l) => ({
      id: `local-${l.id}`,
      time: l.time,
      source: l.source,
      message: l.message,
      type: l.type,
      href: null as string | null,
    })),
  ]

  return (
    <div className="h-full flex flex-col bg-black">
      <div className="px-4 py-3 border-b border-green-500/30 shrink-0 bg-black">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-green-400" />
          <h3 className="text-sm font-semibold text-green-400 font-mono">
            {t.dashboard.activityLog.title}
          </h3>
          <span className="ml-auto text-xs text-green-400 font-mono">
            {combined.length} {t.dashboard.activityLog.events}
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto custom-scrollbar p-4 font-mono">
        {combined.length === 0 ? (
          <div className="flex items-center justify-center h-full min-h-[8rem]">
            <p className="text-gray-500 font-mono text-xs">{t.dashboard.activityLog.waiting}</p>
          </div>
        ) : (
          <div className="space-y-1.5">
            {combined.map((entry) => {
              const inner = (
                <div className="text-xs font-mono leading-snug hover:bg-white/5 rounded px-1 py-0.5 transition-colors">
                  <span className="text-gray-500">[{entry.time}]</span>
                  <span className={`ml-2 font-bold ${getSourceColor(entry.type)}`}>
                    [{entry.source}]
                  </span>
                  <span className="ml-2 text-gray-300">{entry.message}</span>
                </div>
              )
              return entry.href ? (
                <Link key={entry.id} href={entry.href} className="block">
                  {inner}
                </Link>
              ) : (
                <div key={entry.id}>{inner}</div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
