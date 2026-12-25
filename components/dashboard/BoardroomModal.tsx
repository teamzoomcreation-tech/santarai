"use client"

import React, { useCallback, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  X,
  Users,
  Sparkles,
  Loader2,
  Rocket,
  Download,
  History,
  Globe,
  Brain,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  MessageSquare,
  FileSpreadsheet,
  ArrowRight,
} from "lucide-react"
import { useDashboardStore } from "@/lib/store"
import { useLanguage } from "@/components/providers/LanguageProvider"
import { translations } from "@/lib/i18n"
import { getAgentTheme } from "@/lib/agentTheme"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import type { BoardroomActionPlan, BoardroomTurn } from "@/app/api/boardroom/route"

export interface BoardroomAgent {
  id: string
  name: string
  role: string
}

interface BoardroomSessionRecord {
  id: string
  objective: string
  participant_ids: string[]
  status: string
  transcript: BoardroomTurn[]
  executive_summary: string | null
  action_plan: BoardroomActionPlan | null
  project_id: string | null
  created_at: string
}

interface BoardroomModalProps {
  open: boolean
  onClose: () => void
  agents: BoardroomAgent[]
  onProjectDeployed?: (projectId: string) => void
}

const PRESET_OBJECTIVES = [
  "Définir notre stratégie d'acquisition clients pour les 30 prochains jours avec budget, messages clés et visuels.",
  "Analyser nos 3 principaux concurrents sur le web et préparer une offre commerciale différenciante + tableau comparatif Excel.",
  "Préparer le lancement d'une nouvelle offre B2B : positionnement, page d'atterrissage HTML, séquence email et plan de prospection.",
]

export function BoardroomModal({
  open,
  onClose,
  agents,
  onProjectDeployed,
}: BoardroomModalProps) {
  const router = useRouter()
  const { currentLang } = useLanguage()
  const t = translations[currentLang] ?? translations.fr

  const meetingObjective = useDashboardStore((s) => s.meetingObjective)
  const setMeetingObjective = useDashboardStore((s) => s.setMeetingObjective)
  const meetingSelectedAgentIds = useDashboardStore((s) => s.meetingSelectedAgentIds)
  const setMeetingSelectedAgentIds = useDashboardStore((s) => s.setMeetingSelectedAgentIds)
  const broadcastMeetingDirective = useDashboardStore((s) => s.broadcastMeetingDirective)

  const [activeTab, setActiveTab] = useState<"new" | "history">("new")
  const [isRunning, setIsRunning] = useState(false)
  const [isDeploying, setIsDeploying] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [sessions, setSessions] = useState<BoardroomSessionRecord[]>([])
  const [activeSession, setActiveSession] = useState<BoardroomSessionRecord | null>(null)

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true)
    try {
      const res = await fetch("/api/boardroom", { credentials: "include" })
      if (!res.ok) return
      const data = await res.json()
      if (Array.isArray(data.sessions)) {
        setSessions(data.sessions)
      }
    } catch {
      // Non bloquant
    } finally {
      setLoadingHistory(false)
    }
  }, [])

  useEffect(() => {
    if (open) {
      loadHistory()
    }
  }, [open, loadHistory])

  const toggleAgent = useCallback(
    (id: string) => {
      if (meetingSelectedAgentIds.includes(id)) {
        setMeetingSelectedAgentIds(meetingSelectedAgentIds.filter((x) => x !== id))
      } else {
        if (meetingSelectedAgentIds.length >= 6) {
          toast.info("Maximum 6 salariés par réunion Comex pour garder des échanges précis.")
          return
        }
        setMeetingSelectedAgentIds([...meetingSelectedAgentIds, id])
      }
    },
    [meetingSelectedAgentIds, setMeetingSelectedAgentIds]
  )

  const handleSelectRecommended = useCallback(() => {
    setMeetingSelectedAgentIds(agents.slice(0, Math.min(4, agents.length)).map((a) => a.id))
  }, [agents, setMeetingSelectedAgentIds])

  const handleStartMeeting = useCallback(async () => {
    const objective = meetingObjective.trim()
    if (objective.length < 5) {
      toast.error("Indiquez un ordre du jour précis (au moins 5 caractères).")
      return
    }
    if (meetingSelectedAgentIds.length < 2) {
      toast.error("Sélectionnez au moins 2 salariés IA pour démarrer une réunion collaborative.")
      return
    }

    setIsRunning(true)
    setActiveSession(null)
    broadcastMeetingDirective()

    try {
      const res = await fetch("/api/boardroom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          objective,
          participantIds: meetingSelectedAgentIds,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.session) {
        toast.error(data.error ?? "Impossible de lancer la réunion Comex.")
        return
      }
      setActiveSession(data.session as BoardroomSessionRecord)
      setSessions((prev) => [data.session as BoardroomSessionRecord, ...prev.filter((s) => s.id !== data.session.id)])
      toast.success("Réunion Comex terminée — PV et Plan d'Action prêts !")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur réseau pendant la réunion")
    } finally {
      setIsRunning(false)
    }
  }, [meetingObjective, meetingSelectedAgentIds, broadcastMeetingDirective])

  const handleDeployToProject = useCallback(async () => {
    if (!activeSession) return
    if (activeSession.project_id) {
      onClose()
      router.push(`/dashboard/projects/${activeSession.project_id}`)
      return
    }

    setIsDeploying(true)
    try {
      const res = await fetch(`/api/boardroom/${activeSession.id}/deploy`, {
        method: "POST",
        credentials: "include",
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.projectId) {
        toast.error(data.error ?? "Échec du déploiement du plan d'action.")
        return
      }

      const projectId = String(data.projectId)
      setActiveSession((prev) => (prev ? { ...prev, project_id: projectId } : prev))
      setSessions((prev) =>
        prev.map((s) => (s.id === activeSession.id ? { ...s, project_id: projectId } : s))
      )

      // Déclencher l'auto-exécution chaînée des salariés en arrière-plan
      fetch(`/api/projects/${projectId}/auto-execute`, {
        method: "POST",
        credentials: "include",
      }).catch(() => {})

      onProjectDeployed?.(projectId)
      toast.success("Projet créé & équipe lancée en production autonome !")
      onClose()
      router.push(`/dashboard/projects/${projectId}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur lors du déploiement")
    } finally {
      setIsDeploying(false)
    }
  }, [activeSession, onClose, onProjectDeployed, router])

  const handleExportMinutes = useCallback(() => {
    if (!activeSession) return
    const plan = activeSession.action_plan
    const lines = [
      `# Compte-Rendu de Réunion Comex — SantarAI`,
      `**Date :** ${new Date(activeSession.created_at).toLocaleString("fr-FR")}`,
      `**Ordre du jour :** ${activeSession.objective}`,
      ``,
      `## Synthèse Exécutive`,
      activeSession.executive_summary ?? "",
      ``,
      ...(plan?.keyDecisions?.length
        ? [`## Décisions Clés`, ...plan.keyDecisions.map((d) => `- ${d}`), ``]
        : []),
      ...(plan?.risks?.length
        ? [`## Risques & Parades`, ...plan.risks.map((r) => `- ${r}`), ``]
        : []),
      `## Tour de Table des Salariés`,
      ...(activeSession.transcript ?? []).flatMap((turn) => [
        `### ${turn.agentName} (${turn.agentRole})`,
        turn.message,
        ...(turn.sources?.length ? [`*Sources :* ${turn.sources.join(" | ")}`] : []),
        ``,
      ]),
      ...(plan?.missions?.length
        ? [
            `## Plan d'Action (${plan.name})`,
            ...plan.missions.map(
              (m, i) => `${i + 1}. **${m.agent_name}** — ${m.title} (${m.deliverable_type.toUpperCase()})\n   ${m.description}`
            ),
          ]
        : []),
    ]
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `PV-Comex-${new Date(activeSession.created_at).toISOString().slice(0, 10)}.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    toast.success("Compte-rendu Markdown téléchargé")
  }, [activeSession])

  if (!open) return null

  const selectedNames = agents
    .filter((a) => meetingSelectedAgentIds.includes(a.id))
    .map((a) => a.name)

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-md p-0 sm:p-4">
      <div
        className={cn(
          "relative flex h-full w-full max-w-6xl flex-col overflow-hidden rounded-none border border-cyan-500/30 bg-[#050b18] shadow-[0_0_80px_rgba(6,182,212,0.18)]",
          "sm:rounded-2xl sm:max-h-[92vh]"
        )}
        aria-modal="true"
        role="dialog"
        aria-labelledby="boardroom-title"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-cyan-500/20 bg-slate-950/80 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500/30 to-cyan-500/30 border border-cyan-400/30">
              <Users className="h-5 w-5 text-cyan-300" />
            </div>
            <div>
              <h2 id="boardroom-title" className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                Salle de Réunion Virtuelle (Comex IA)
                <span className="text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  Live Multi-Agents
                </span>
              </h2>
              <p className="text-xs text-slate-400">
                Convoquez vos salariés : ils débattent, font des recherches Web/RAG et produisent un plan d&apos;action déployable en 1 clic.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden sm:flex rounded-lg border border-white/10 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("new")}
                className={cn(
                  "px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5",
                  activeTab === "new"
                    ? "bg-cyan-600 text-white"
                    : "text-slate-400 hover:text-white"
                )}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Salle active
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("history")}
                className={cn(
                  "px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5",
                  activeTab === "history"
                    ? "bg-cyan-600 text-white"
                    : "text-slate-400 hover:text-white"
                )}
              >
                <History className="h-3.5 w-3.5" />
                Archives ({sessions.length})
              </button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onClose}
              className="text-slate-400 hover:text-white"
              aria-label={t.dashboard.hq.boardroom.close}
            >
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6 min-h-0">
          {activeTab === "history" ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white uppercase tracking-wider">
                  Historique des Comités de Direction
                </h3>
                {loadingHistory && <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />}
              </div>
              {sessions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 p-10 text-center text-slate-400 text-sm">
                  Aucune réunion archivée pour l&apos;instant. Lancez votre premier Comex dans l&apos;onglet &laquo; Salle active &raquo;.
                </div>
              ) : (
                <div className="grid gap-3">
                  {sessions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => {
                        setActiveSession(s)
                        setActiveTab("new")
                      }}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 hover:border-cyan-500/40 hover:bg-slate-900 p-4 text-left transition-all"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-sm font-semibold text-white line-clamp-1">{s.objective}</div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <span>{new Date(s.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}</span>
                          <span>•</span>
                          <span>{(s.participant_ids ?? []).length} participants</span>
                          {s.project_id && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold">
                              Déployé en Projet
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-cyan-400 shrink-0">
                        Ouvrir le PV <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Colonne gauche : Cadrage & Participants (5 cols) */}
              <div className="lg:col-span-5 space-y-5">
                <div className="space-y-2">
                  <Label htmlFor="boardroom-objective" className="text-slate-200 text-xs uppercase tracking-wider font-semibold">
                    1. Ordre du jour du PDG
                  </Label>
                  <Textarea
                    id="boardroom-objective"
                    value={meetingObjective}
                    onChange={(e) => setMeetingObjective(e.target.value)}
                    disabled={isRunning}
                    placeholder="Ex : Analyser la concurrence, définir notre offre Q2 et préparer la campagne de lancement…"
                    className="min-h-[110px] resize-y bg-slate-900/70 border-cyan-500/20 text-white placeholder:text-slate-500"
                    rows={4}
                  />
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {PRESET_OBJECTIVES.map((preset, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={isRunning}
                        onClick={() => setMeetingObjective(preset)}
                        className="text-[11px] px-2.5 py-1 rounded-full border border-slate-700 bg-slate-900/80 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors text-left"
                      >
                        Modèle #{idx + 1}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs uppercase tracking-wider font-semibold text-slate-200">
                      <Users className="h-4 w-4 text-cyan-400" />
                      2. Convoquer les salariés ({meetingSelectedAgentIds.length}/6)
                    </div>
                    {agents.length >= 2 && (
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={handleSelectRecommended}
                        className="text-[11px] text-cyan-400 hover:text-cyan-300 font-medium"
                      >
                        Sélection rapide
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[280px] overflow-y-auto pr-1">
                    {agents.map((agent) => {
                      const selected = meetingSelectedAgentIds.includes(agent.id)
                      const theme = getAgentTheme(agent.id)
                      return (
                        <button
                          type="button"
                          key={agent.id}
                          disabled={isRunning}
                          onClick={() => toggleAgent(agent.id)}
                          className={cn(
                            "flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-all",
                            selected
                              ? "border-cyan-400/70 bg-cyan-500/10 text-white shadow-[0_0_15px_rgba(6,182,212,0.12)]"
                              : "border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                          )}
                        >
                          <div
                            className="h-8 w-8 rounded-lg flex items-center justify-center text-xs font-black text-slate-950 shrink-0"
                            style={{ background: theme.hex }}
                          >
                            {agent.name.charAt(0)}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-xs text-white truncate">{agent.name}</div>
                            <div className="text-[11px] text-slate-400 truncate">{agent.role}</div>
                          </div>
                          <div
                            className={cn(
                              "h-4 w-4 shrink-0 rounded-full border flex items-center justify-center",
                              selected ? "border-cyan-400 bg-cyan-500/30" : "border-slate-600"
                            )}
                          >
                            {selected && <div className="h-2 w-2 rounded-full bg-cyan-300" />}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                  {agents.length < 2 && (
                    <p className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
                      Recrutez au moins 2 salariés dans la page Recrutement pour organiser un débat Comex multi-agents.
                    </p>
                  )}
                </div>

                <Button
                  type="button"
                  disabled={isRunning || meetingSelectedAgentIds.length < 2}
                  onClick={handleStartMeeting}
                  className="w-full h-12 bg-gradient-to-r from-indigo-600 via-cyan-600 to-teal-600 hover:from-indigo-500 hover:to-teal-500 text-white font-bold uppercase tracking-wider text-xs shadow-lg gap-2"
                >
                  {isRunning ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Réunion Comex en cours ({selectedNames.join(" → ")})…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      Démarrer la Réunion Comex
                    </>
                  )}
                </Button>
              </div>

              {/* Colonne droite : Table Ronde Live + Synthèse + Plan d'Action (7 cols) */}
              <div className="lg:col-span-7 flex flex-col rounded-2xl border border-slate-800 bg-slate-950/70 p-4 sm:p-5 min-h-[420px]">
                {isRunning ? (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-5">
                    <div className="relative">
                      <div className="h-20 w-20 rounded-full border-2 border-cyan-500/30 animate-ping absolute inset-0" />
                      <div className="h-20 w-20 rounded-full bg-gradient-to-br from-indigo-600/30 to-cyan-500/30 border border-cyan-400/50 flex items-center justify-center relative">
                        <Loader2 className="h-8 w-8 animate-spin text-cyan-300" />
                      </div>
                    </div>
                    <div className="space-y-1.5 max-w-md">
                      <h3 className="text-base font-bold text-white">Comité de Direction en séance…</h3>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {selectedNames.join(", ")} consultent la mémoire de l&apos;entreprise, effectuent des recherches Web en direct et réagissent tour à tour avant de bâtir le plan d&apos;action.
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                      {selectedNames.map((n) => (
                        <span
                          key={n}
                          className="px-3 py-1 rounded-full bg-indigo-500/15 border border-indigo-400/30 text-indigo-200 text-xs font-semibold animate-pulse"
                        >
                          {n} en conférence
                        </span>
                      ))}
                    </div>
                  </div>
                ) : activeSession ? (
                  <div className="space-y-5">
                    {/* Synthèse Exécutive */}
                    <div className="rounded-xl border border-cyan-500/30 bg-gradient-to-br from-cyan-950/40 via-slate-900/70 to-indigo-950/40 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-widest text-cyan-300 flex items-center gap-1.5">
                          <CheckCircle2 className="h-4 w-4" />
                          Synthèse Exécutive (PV)
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {new Date(activeSession.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}
                        </span>
                      </div>
                      <div className="prose prose-invert prose-sm max-w-none text-slate-200">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {activeSession.executive_summary ?? ""}
                        </ReactMarkdown>
                      </div>
                      {activeSession.action_plan?.keyDecisions && activeSession.action_plan.keyDecisions.length > 0 && (
                        <div className="grid sm:grid-cols-2 gap-3 pt-2 border-t border-white/10">
                          <div>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 mb-1.5">
                              Décisions actées
                            </div>
                            <ul className="space-y-1 text-xs text-slate-300">
                              {activeSession.action_plan.keyDecisions.map((d, i) => (
                                <li key={i} className="flex items-start gap-1.5">
                                  <span className="text-emerald-400 mt-0.5">•</span>
                                  <span>{d}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                          {activeSession.action_plan.risks && activeSession.action_plan.risks.length > 0 && (
                            <div>
                              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-400 mb-1.5 flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3" /> Points de vigilance
                              </div>
                              <ul className="space-y-1 text-xs text-slate-300">
                                {activeSession.action_plan.risks.map((r, i) => (
                                  <li key={i} className="flex items-start gap-1.5">
                                    <span className="text-amber-400 mt-0.5">•</span>
                                    <span>{r}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Tour de table des salariés */}
                    <div className="space-y-3">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                        <MessageSquare className="h-3.5 w-3.5 text-indigo-400" />
                        Interventions du Tour de Table ({(activeSession.transcript ?? []).length})
                      </h4>
                      <div className="space-y-3">
                        {(activeSession.transcript ?? []).map((turn, idx) => {
                          const theme = getAgentTheme(turn.agentId)
                          return (
                            <div
                              key={`${turn.agentId}-${idx}`}
                              className="rounded-xl border border-slate-800 bg-slate-900/70 p-3.5 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="h-6 w-6 rounded-md flex items-center justify-center text-[11px] font-black text-slate-950"
                                    style={{ background: theme.hex }}
                                  >
                                    {turn.agentName.charAt(0)}
                                  </span>
                                  <span className="font-bold text-sm text-white">{turn.agentName}</span>
                                  <span className="text-xs text-slate-400">· {turn.agentRole}</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {turn.toolsUsed?.includes("search_web") && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-semibold text-cyan-300">
                                      <Globe className="h-3 w-3" /> Web Live
                                    </span>
                                  )}
                                  {turn.toolsUsed?.includes("search_company_memory") && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-[10px] font-semibold text-purple-300">
                                      <Brain className="h-3 w-3" /> RAG
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="prose prose-invert prose-xs max-w-none text-slate-200 text-xs leading-relaxed">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.message}</ReactMarkdown>
                              </div>
                              {turn.sources && turn.sources.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  {turn.sources.slice(0, 3).map((src, i) => (
                                    <a
                                      key={i}
                                      href={src}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-[10px] text-cyan-400 hover:text-cyan-300 bg-cyan-500/10 px-2 py-0.5 rounded border border-cyan-500/20 max-w-[220px] truncate"
                                    >
                                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                      <span className="truncate">{src.replace(/^https?:\/\//, "")}</span>
                                    </a>
                                  ))}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    {/* Plan d'action prêt à déployer */}
                    {activeSession.action_plan?.missions && activeSession.action_plan.missions.length > 0 && (
                      <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                              <FileSpreadsheet className="h-3.5 w-3.5" />
                              Plan d&apos;Action Prêt à Exécuter : {activeSession.action_plan.name}
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Chaque salarié exécutera sa mission en chaîne et livrera ses fichiers dans le projet.
                            </p>
                          </div>
                        </div>
                        <div className="space-y-2">
                          {activeSession.action_plan.missions.map((m, idx) => (
                            <div
                              key={idx}
                              className="flex items-start justify-between gap-3 rounded-lg border border-white/10 bg-slate-950/60 p-2.5"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300">
                                    #{idx + 1} {m.agent_name}
                                  </span>
                                  <span className="text-xs font-semibold text-white truncate">{m.title}</span>
                                </div>
                                <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{m.description}</p>
                              </div>
                              <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
                                .{m.deliverable_type || "md"}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-4">
                    <div className="h-16 w-16 rounded-2xl bg-slate-900 border border-cyan-500/20 flex items-center justify-center">
                      <Users className="h-8 w-8 text-cyan-400/70" />
                    </div>
                    <div className="space-y-1.5 max-w-md">
                      <h3 className="text-sm font-bold text-white">Prêt pour le Comité de Direction</h3>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Définissez l&apos;ordre du jour à gauche et convoquez entre 2 et 6 salariés IA. Ils débattront ensemble avec accès au Web et à vos documents internes, puis vous pourrez transformer leurs décisions en projet exécuté automatiquement.
                      </p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap shrink-0 items-center justify-between gap-3 border-t border-cyan-500/20 bg-slate-950/90 px-6 py-3.5">
          <div className="text-xs text-slate-400">
            {activeSession
              ? `Réunion enregistrée • ${(activeSession.transcript ?? []).length} interventions`
              : "Chaque réunion récompense les participants (+10 XP) et archive le PV."}
          </div>
          <div className="flex items-center gap-2.5">
            {activeSession && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleExportMinutes}
                  className="border-slate-700 text-slate-200 hover:bg-slate-800 text-xs gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  Exporter PV (.md)
                </Button>
                <Button
                  type="button"
                  disabled={isDeploying}
                  onClick={handleDeployToProject}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs gap-1.5 shadow-lg"
                >
                  {isDeploying ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Rocket className="h-3.5 w-3.5" />
                  )}
                  {activeSession.project_id
                    ? "Ouvrir le Projet déployé"
                    : "Déployer en Projet & Lancer les Salariés"}
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="border-slate-700 text-slate-300 text-xs"
            >
              {t.dashboard.hq.boardroom.close}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
