"use client"

import Link from "next/link"
import { TrendingUp, Clock, Target, Zap, ArrowUpRight, ShieldCheck, CalendarClock } from "lucide-react"
import { useAgents } from "@/contexts/agents-context"
import type { LiveDashboardMetrics } from "@/app/api/hq/live-state/route"

interface ProductivityWidgetProps {
  metrics?: LiveDashboardMetrics | null
}

export function ProductivityWidget({ metrics }: ProductivityWidgetProps) {
  const { agents } = useAgents()
  const recruitedCount = agents?.length ?? 0

  const completed = metrics?.completedMissions ?? 0
  const total = metrics?.totalMissions ?? 0
  const successRate = metrics?.successRate ?? 0
  const hoursSaved = metrics?.hoursSaved ?? 0
  const activeAgents = metrics?.workingCount ?? 0
  const estimatedValueEur = metrics?.estimatedValueEur ?? 0
  const pendingApprovals = metrics?.pendingApprovalsCount ?? 0
  const activeRoutines = metrics?.activeRoutinesCount ?? 0

  const kpis = [
    {
      label: "Missions réussies",
      value: completed,
      total: Math.max(total, 1),
      icon: Target,
      color: "text-emerald-400",
      bg: "bg-emerald-500/10",
      bar: "bg-emerald-500",
      suffix: `/ ${total}`,
    },
    {
      label: "Taux de succès",
      value: successRate,
      total: 100,
      icon: TrendingUp,
      color: "text-indigo-400",
      bg: "bg-indigo-500/10",
      bar: "bg-indigo-500",
      suffix: "%",
    },
    {
      label: "Heures économisées",
      value: hoursSaved,
      total: Math.max(hoursSaved, 10),
      icon: Clock,
      color: "text-cyan-400",
      bg: "bg-cyan-500/10",
      bar: "bg-cyan-500",
      suffix: "h",
    },
    {
      label: "Salariés en production",
      value: activeAgents,
      total: Math.max(recruitedCount, 1),
      icon: Zap,
      color: "text-amber-400",
      bg: "bg-amber-500/10",
      bar: "bg-amber-500",
      suffix: `/ ${recruitedCount}`,
    },
  ]

  return (
    <div className="rounded-xl border border-white/5 bg-gray-900/30 p-4 sm:p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-white">Productivité & ROI (Données Réelles)</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {metrics?.totalDeliverables ?? 0} fichier(s) livré(s) · {metrics?.completedTasks ?? 0} tâche(s) terminée(s)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {pendingApprovals > 0 && (
            <Link
              href="/dashboard/automations"
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold hover:bg-amber-500/25 transition-colors"
            >
              <ShieldCheck size={12} />
              {pendingApprovals} validation{pendingApprovals > 1 ? "s" : ""} PDG
            </Link>
          )}
          <Link
            href="/dashboard/automations"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-300 text-xs font-semibold hover:bg-indigo-500/20 transition-colors"
          >
            <CalendarClock size={12} />
            {activeRoutines} routine{activeRoutines > 1 ? "s" : ""} 24/7
          </Link>
          {estimatedValueEur > 0 && (
            <div className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20">
              <ArrowUpRight size={12} className="text-emerald-400" />
              <span className="text-xs font-bold text-emerald-400">
                +{estimatedValueEur}€ estimés
              </span>
            </div>
          )}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {kpis.map((kpi) => {
          const Icon = kpi.icon
          const pct = Math.min((kpi.value / kpi.total) * 100, 100)
          return (
            <div key={kpi.label} className="space-y-2">
              <div className={`w-8 h-8 rounded-lg ${kpi.bg} flex items-center justify-center`}>
                <Icon size={14} className={kpi.color} />
              </div>
              <div>
                <div className="flex items-baseline gap-1">
                  <span className={`text-lg font-bold ${kpi.color}`}>{kpi.value}</span>
                  <span className="text-xs text-slate-500">{kpi.suffix}</span>
                </div>
                <div className="text-[11px] text-slate-500 leading-tight">{kpi.label}</div>
              </div>
              <div className="w-full h-1 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-700 ${kpi.bar}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
