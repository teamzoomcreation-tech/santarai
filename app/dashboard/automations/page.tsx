'use client'

import React, { useCallback, useEffect, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { toast } from 'sonner'
import Link from 'next/link'
import {
  Workflow,
  ShieldCheck,
  Clock,
  Play,
  Pause,
  Trash2,
  CheckCircle2,
  XCircle,
  Loader2,
  Plus,
  Send,
  FileText,
  FileSpreadsheet,
  ExternalLink,
  AlertCircle,
  Sparkles,
  CalendarClock,
  Plug,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { useAgents } from '@/contexts/agents-context'
import { getAgentTheme } from '@/lib/agentTheme'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface ConnectorOption {
  id: string
  name: string
  provider: string
  is_active: boolean
}

interface PendingAction {
  id: string
  agent_id: string | null
  agent_name: string
  action_type: string
  connector_id: string | null
  connector?: ConnectorOption | null
  title: string
  summary: string | null
  payload: {
    message?: string
    recipient?: string | null
    deliverables?: Array<{ name: string; url: string; format?: string }>
    webSources?: string[]
  }
  status: 'pending' | 'executed' | 'rejected' | 'failed'
  execution_result?: Record<string, unknown> | null
  reviewed_at: string | null
  created_at: string
}

interface RoutineRun {
  id: string
  status: 'running' | 'completed' | 'failed'
  output_content: string | null
  deliverables: Array<{ name: string; url: string; format: string; size?: number }>
  execution_steps: Array<{
    id?: string
    tool?: string
    label?: string
    status?: string
    summary?: string
  }>
  image_url: string | null
  error_message: string | null
  started_at: string
  completed_at: string | null
}

interface AgentRoutine {
  id: string
  title: string
  agent_id: string
  agent_name: string
  instruction: string
  cadence: 'every_6h' | 'daily' | 'weekly' | 'monthly'
  run_hour_utc: number
  run_day_of_week: number | null
  is_active: boolean
  connector_id: string | null
  require_approval: boolean
  last_run_at: string | null
  next_run_at: string
  last_status: string | null
  last_output_summary: string | null
  run_count: number
  recentRuns?: RoutineRun[]
}

const CADENCE_LABELS: Record<string, string> = {
  every_6h: 'Toutes les 6h',
  daily: 'Quotidien',
  weekly: 'Hebdomadaire',
  monthly: 'Mensuel',
}

const DAY_LABELS = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi']

const ACTION_TYPE_LABELS: Record<string, string> = {
  send_slack: 'Notification Slack',
  send_discord: 'Message Discord',
  send_webhook: 'Envoi Webhook',
  send_email_draft: 'Brouillon Email',
  publish_post: 'Publication Sociale',
}

const ROUTINE_PRESETS = [
  {
    title: 'Veille Concurrentielle Hebdo',
    agentId: 'watchtower',
    agentName: 'WATCHTOWER',
    cadence: 'weekly' as const,
    runHourUtc: 8,
    runDayOfWeek: 1,
    instruction:
      "Effectue une veille concurrentielle en ligne sur notre secteur d'activité. Identifie 3 actualités clés, évolutions tarifaires ou offres nouvelles chez nos concurrents. Produis un mémo stratégique synthétique avec URLs sources et 3 actions recommandées.",
  },
  {
    title: 'Audit SEO & Mots-clés Opportunités',
    agentId: 'radar',
    agentName: 'RADAR',
    cadence: 'weekly' as const,
    runHourUtc: 9,
    runDayOfWeek: 2,
    instruction:
      "Recherche les tendances de requêtes et mots-clés à fort potentiel dans notre secteur. Génère un fichier Excel (.xlsx) contenant 15 idées de contenus SEO (mot-clé, intention, angle éditorial, priorité) et un plan d'action.",
  },
  {
    title: 'Pack Posts LinkedIn de la Semaine',
    agentId: 'ghost',
    agentName: 'GHOST',
    cadence: 'weekly' as const,
    runHourUtc: 7,
    runDayOfWeek: 1,
    instruction:
      "Rédige 3 posts LinkedIn B2B à fort taux d'engagement adaptés à notre entreprise (hook percutant, corps structuré, call-to-action). Prépare également le post #1 en brouillon prêt à publier via l'outil propose_external_action.",
  },
  {
    title: 'Rapport KPI & Synthèse Exécutive',
    agentId: 'kami',
    agentName: 'KAMI',
    cadence: 'daily' as const,
    runHourUtc: 18,
    runDayOfWeek: null,
    instruction:
      "Consulte la mémoire interne de l'entreprise et prépare un point quotidien des priorités, risques et indicateurs clés à suivre pour le PDG, avec un tableau Excel (.xlsx) de suivi hebdomadaire.",
  },
]

export default function AutomationsPage() {
  const { agents } = useAgents()
  const [activeTab, setActiveTab] = useState<'approvals' | 'routines'>('approvals')
  const [loading, setLoading] = useState(true)
  const [actions, setActions] = useState<PendingAction[]>([])
  const [routines, setRoutines] = useState<AgentRoutine[]>([])
  const [connectors, setConnectors] = useState<ConnectorOption[]>([])
  const [showHistory, setShowHistory] = useState(false)

  // États édition / review actions
  const [editedMessages, setEditedMessages] = useState<Record<string, string>>({})
  const [selectedConnectors, setSelectedConnectors] = useState<Record<string, string>>({})
  const [reviewingId, setReviewingId] = useState<string | null>(null)

  // États création routine
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [runningRoutineId, setRunningRoutineId] = useState<string | null>(null)
  const [viewingRun, setViewingRun] = useState<{ routine: AgentRoutine; run: RoutineRun } | null>(null)

  const [formTitle, setFormTitle] = useState('')
  const [formAgentId, setFormAgentId] = useState('watchtower')
  const [formAgentName, setFormAgentName] = useState('WATCHTOWER')
  const [formCadence, setFormCadence] = useState<'every_6h' | 'daily' | 'weekly' | 'monthly'>('weekly')
  const [formHourUtc, setFormHourUtc] = useState(8)
  const [formDayOfWeek, setFormDayOfWeek] = useState(1)
  const [formInstruction, setFormInstruction] = useState('')
  const [formConnectorId, setFormConnectorId] = useState('')
  const [formRequireApproval, setFormRequireApproval] = useState(true)

  const fetchAll = useCallback(async () => {
    setLoading(true)
    try {
      const [appRes, rtRes, connRes] = await Promise.all([
        fetch('/api/approvals', { credentials: 'include' }),
        fetch('/api/routines', { credentials: 'include' }),
        fetch('/api/connectors', { credentials: 'include' }),
      ])
      if (appRes.ok) {
        const d = await appRes.json()
        setActions(Array.isArray(d.actions) ? d.actions : [])
      }
      if (rtRes.ok) {
        const d = await rtRes.json()
        setRoutines(Array.isArray(d.routines) ? d.routines : [])
      }
      if (connRes.ok) {
        const d = await connRes.json()
        const outbound = (Array.isArray(d.connectors) ? d.connectors : []).filter(
          (c: ConnectorOption) => c.provider !== 'inbound_webhook' && c.is_active
        )
        setConnectors(outbound)
      }
    } catch {
      toast.error('Impossible de charger les automatisations.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchAll()
  }, [fetchAll])

  const pendingActions = actions.filter((a) => a.status === 'pending')
  const pastActions = actions.filter((a) => a.status !== 'pending')
  const activeRoutinesCount = routines.filter((r) => r.is_active).length
  const totalRunsCount = routines.reduce((sum, r) => sum + Number(r.run_count ?? 0), 0)

  const handleReviewAction = async (
    action: PendingAction,
    decision: 'approve' | 'reject'
  ) => {
    setReviewingId(action.id)
    try {
      const editedMessage = editedMessages[action.id] ?? action.payload?.message ?? ''
      const connectorId = selectedConnectors[action.id] ?? action.connector_id ?? ''
      const res = await fetch(`/api/approvals/${action.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          decision,
          editedMessage,
          connectorId: connectorId || undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? "Échec du traitement de l'action.")
        await fetchAll()
        return
      }
      toast.success(
        decision === 'approve'
          ? data.dispatched
            ? 'Action validée et envoyée vers votre outil externe !'
            : 'Brouillon validé et prêt à diffuser.'
          : 'Action rejetée.'
      )
      await fetchAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur réseau')
    } finally {
      setReviewingId(null)
    }
  }

  const openPresetModal = (preset: (typeof ROUTINE_PRESETS)[number]) => {
    setFormTitle(preset.title)
    setFormAgentId(preset.agentId)
    setFormAgentName(preset.agentName)
    setFormCadence(preset.cadence)
    setFormHourUtc(preset.runHourUtc)
    setFormDayOfWeek(preset.runDayOfWeek ?? 1)
    setFormInstruction(preset.instruction)
    setFormConnectorId(connectors[0]?.id ?? '')
    setFormRequireApproval(true)
    setCreateOpen(true)
  }

  const openBlankModal = () => {
    const first = agents[0]
    setFormTitle('')
    setFormAgentId(first?.id ?? 'zen')
    setFormAgentName(first?.name ?? 'ZEN')
    setFormCadence('weekly')
    setFormHourUtc(8)
    setFormDayOfWeek(1)
    setFormInstruction('')
    setFormConnectorId(connectors[0]?.id ?? '')
    setFormRequireApproval(true)
    setCreateOpen(true)
  }

  const handleCreateRoutine = async (e: React.FormEvent) => {
    e.preventDefault()
    if (formTitle.trim().length < 3 || formInstruction.trim().length < 10) {
      toast.error('Veuillez renseigner un titre et une consigne détaillée.')
      return
    }
    setCreating(true)
    try {
      const res = await fetch('/api/routines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          title: formTitle.trim(),
          agentId: formAgentId,
          agentName: formAgentName,
          cadence: formCadence,
          runHourUtc: formHourUtc,
          runDayOfWeek: formCadence === 'weekly' ? formDayOfWeek : null,
          instruction: formInstruction.trim(),
          connectorId: formConnectorId || null,
          requireApproval: formRequireApproval,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? 'Échec création de la routine.')
        return
      }
      toast.success('Routine 24/7 créée et planifiée !')
      setCreateOpen(false)
      setActiveTab('routines')
      await fetchAll()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur réseau')
    } finally {
      setCreating(false)
    }
  }

  const handleToggleRoutine = async (routine: AgentRoutine) => {
    try {
      const res = await fetch(`/api/routines/${routine.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ is_active: !routine.is_active }),
      })
      if (!res.ok) {
        toast.error('Impossible de modifier le statut.')
        return
      }
      toast.success(!routine.is_active ? 'Routine activée.' : 'Routine mise en pause.')
      await fetchAll()
    } catch {
      toast.error('Erreur réseau.')
    }
  }

  const handleRunRoutineNow = async (routine: AgentRoutine) => {
    setRunningRoutineId(routine.id)
    toast.info(`${routine.agent_name} démarre "${routine.title}"…`)
    try {
      const res = await fetch(`/api/routines/${routine.id}/run`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) {
        toast.error(data.error ?? 'Erreur exécution de la routine.')
        await fetchAll()
        return
      }
      toast.success('Routine exécutée ! Rapport archivé (+25 XP).')
      await fetchAll()
      if (data.run) {
        setViewingRun({ routine, run: data.run as RoutineRun })
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur réseau')
    } finally {
      setRunningRoutineId(null)
    }
  }

  const handleDeleteRoutine = async (id: string) => {
    if (!window.confirm('Supprimer définitivement cette routine ?')) return
    try {
      const res = await fetch(`/api/routines/${id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) {
        toast.error('Suppression impossible.')
        return
      }
      toast.success('Routine supprimée.')
      await fetchAll()
    } catch {
      toast.error('Erreur réseau.')
    }
  }

  return (
    <div className="p-4 md:p-8 min-h-screen bg-[#020617] text-white pb-24">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 bg-indigo-500/10 border border-indigo-500/20 rounded-full mb-3">
              <Workflow size={13} className="text-indigo-400" />
              <span className="text-[11px] font-bold text-indigo-300 tracking-wide uppercase">
                Opérations Autonomes 24/7
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-bold">Automatisations & Validations PDG</h1>
            <p className="text-slate-400 text-sm mt-1">
              Pilotez vos salariés récurrents 24/7 et validez en 1 clic leurs actions externes avant exécution.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <Link
              href="/dashboard/integrations"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs font-semibold text-slate-200 transition-colors"
            >
              <Plug size={14} className="text-cyan-400" />
              Connecteurs
            </Link>
            <Button
              type="button"
              onClick={openBlankModal}
              className="bg-gradient-to-r from-cyan-600 to-indigo-600 hover:from-cyan-500 hover:to-indigo-500 text-white text-xs font-bold gap-2"
            >
              <Plus size={15} />
              Nouvelle Routine 24/7
            </Button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl border border-amber-500/25 bg-amber-950/15 p-4 flex items-center gap-4">
            <div className="h-11 w-11 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-400">
              <ShieldCheck size={22} />
            </div>
            <div>
              <div className="text-2xl font-bold text-white font-mono">{pendingActions.length}</div>
              <div className="text-xs text-slate-400">Validations PDG en attente</div>
            </div>
          </div>
          <div className="rounded-xl border border-cyan-500/25 bg-cyan-950/15 p-4 flex items-center gap-4">
            <div className="h-11 w-11 rounded-xl bg-cyan-500/15 flex items-center justify-center text-cyan-400">
              <CalendarClock size={22} />
            </div>
            <div>
              <div className="text-2xl font-bold text-white font-mono">{activeRoutinesCount}</div>
              <div className="text-xs text-slate-400">Routines actives 24/7</div>
            </div>
          </div>
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-4 flex items-center gap-4">
            <div className="h-11 w-11 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-400">
              <Sparkles size={22} />
            </div>
            <div>
              <div className="text-2xl font-bold text-white font-mono">{totalRunsCount}</div>
              <div className="text-xs text-slate-400">Exécutions automatiques livrées</div>
            </div>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-white/10 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('approvals')}
            className={`px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 transition-all ${
              activeTab === 'approvals'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
            }`}
          >
            <ShieldCheck size={16} />
            Validations PDG
            {pendingActions.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-black">
                {pendingActions.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('routines')}
            className={`px-4 py-2 rounded-xl text-sm font-semibold flex items-center gap-2 transition-all ${
              activeTab === 'routines'
                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                : 'text-slate-400 hover:text-white hover:bg-white/5 border border-transparent'
            }`}
          >
            <Clock size={16} />
            Salariés 24/7 ({routines.length})
          </button>
        </div>

        {loading ? (
          <div className="py-16 flex items-center justify-center text-cyan-400 gap-2 text-sm">
            <Loader2 className="h-5 w-5 animate-spin" />
            Chargement de vos opérations autonomes…
          </div>
        ) : activeTab === 'approvals' ? (
          <div className="space-y-6">
            {pendingActions.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/30 p-10 text-center space-y-3">
                <ShieldCheck className="h-10 w-10 text-slate-600 mx-auto" />
                <h3 className="text-base font-semibold text-white">File de validation propre</h3>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Dès qu&apos;un salarié IA prépare un email, une notification Slack/Discord, un webhook ou un post social, il apparaît ici pour votre validation en 1 clic.
                </p>
              </div>
            ) : (
              <div className="grid gap-4">
                {pendingActions.map((action) => {
                  const theme = getAgentTheme(action.agent_id ?? action.agent_name)
                  const currentMessage = editedMessages[action.id] ?? action.payload?.message ?? ''
                  const currentConnector = selectedConnectors[action.id] ?? action.connector_id ?? ''
                  const isBusy = reviewingId === action.id
                  return (
                    <div
                      key={action.id}
                      className="rounded-2xl border border-amber-500/30 bg-[#070f21] p-5 space-y-4 shadow-lg"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <div
                            className="h-10 w-10 rounded-xl flex items-center justify-center text-sm font-black text-slate-950 shrink-0"
                            style={{ background: theme.hex }}
                          >
                            {action.agent_name.charAt(0)}
                          </div>
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="font-bold text-white text-sm">{action.title}</h3>
                              <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">
                                {ACTION_TYPE_LABELS[action.action_type] ?? action.action_type}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Proposé par <strong className="text-cyan-300">{action.agent_name}</strong> ·{' '}
                              {new Date(action.created_at).toLocaleString('fr-FR', {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                              {action.payload?.recipient ? ` · Cible : ${action.payload.recipient}` : ''}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <Label className="text-[11px] uppercase tracking-wider text-slate-400">
                          Message / Contenu prêt à envoyer (modifiable avant validation)
                        </Label>
                        <Textarea
                          value={currentMessage}
                          onChange={(e) =>
                            setEditedMessages((prev) => ({ ...prev, [action.id]: e.target.value }))
                          }
                          rows={4}
                          className="bg-slate-950/70 border-slate-700 text-slate-100 text-xs font-mono"
                        />
                      </div>

                      {action.payload?.deliverables && action.payload.deliverables.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {action.payload.deliverables.map((d, i) => (
                            <a
                              key={i}
                              href={d.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                            >
                              <FileSpreadsheet size={12} />
                              {d.name}
                              <ExternalLink size={10} />
                            </a>
                          ))}
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-white/10">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-400 shrink-0">Canal :</span>
                          <select
                            value={currentConnector}
                            onChange={(e) =>
                              setSelectedConnectors((prev) => ({ ...prev, [action.id]: e.target.value }))
                            }
                            className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-cyan-500"
                          >
                            <option value="">Valider uniquement (sans envoi externe)</option>
                            {connectors.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.provider})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => handleReviewAction(action, 'reject')}
                            className="border-red-500/40 text-red-300 hover:bg-red-500/10 text-xs gap-1.5"
                          >
                            <XCircle size={14} />
                            Rejeter
                          </Button>
                          <Button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReviewAction(action, 'approve')}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5"
                          >
                            {isBusy ? (
                              <Loader2 size={14} className="animate-spin" />
                            ) : currentConnector ? (
                              <Send size={14} />
                            ) : (
                              <CheckCircle2 size={14} />
                            )}
                            {currentConnector ? 'Approuver & Envoyer' : 'Approuver'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Historique */}
            {pastActions.length > 0 && (
              <div className="rounded-xl border border-white/10 bg-slate-950/40 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowHistory((v) => !v)}
                  className="w-full flex items-center justify-between px-4 py-3 text-xs font-semibold text-slate-300 hover:bg-white/5"
                >
                  <span>Historique des validations ({pastActions.length})</span>
                  {showHistory ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>
                {showHistory && (
                  <div className="divide-y divide-white/5 border-t border-white/10">
                    {pastActions.map((a) => (
                      <div key={a.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-white truncate">
                            <span className="text-cyan-300">{a.agent_name}</span> · {a.title}
                          </div>
                          <div className="text-slate-500 text-[11px]">
                            {ACTION_TYPE_LABELS[a.action_type] ?? a.action_type} ·{' '}
                            {a.reviewed_at
                              ? new Date(a.reviewed_at).toLocaleString('fr-FR', {
                                  dateStyle: 'short',
                                  timeStyle: 'short',
                                })
                              : ''}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                            a.status === 'executed'
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : a.status === 'rejected'
                                ? 'bg-slate-700/60 text-slate-300 border border-slate-600'
                                : 'bg-red-500/15 text-red-300 border border-red-500/30'
                          }`}
                        >
                          {a.status === 'executed'
                            ? 'Exécutée'
                            : a.status === 'rejected'
                              ? 'Rejetée'
                              : 'Échouée'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {/* Modèles prêts à l'emploi */}
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
                Modèles prêts à activer (1 clic)
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                {ROUTINE_PRESETS.map((preset) => {
                  const theme = getAgentTheme(preset.agentId)
                  return (
                    <button
                      key={preset.title}
                      type="button"
                      onClick={() => openPresetModal(preset)}
                      className="rounded-xl border border-white/10 bg-slate-900/50 hover:border-cyan-500/40 hover:bg-slate-900 p-4 text-left transition-all flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className="text-[10px] font-black px-2 py-0.5 rounded text-slate-950"
                          style={{ background: theme.hex }}
                        >
                          {preset.agentName}
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {CADENCE_LABELS[preset.cadence]}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-white">{preset.title}</div>
                      <div className="text-[11px] text-cyan-400 mt-auto pt-1 flex items-center gap-1">
                        <Plus size={12} /> Activer ce modèle
                      </div>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Routines actives */}
            {routines.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/30 p-10 text-center space-y-3">
                <Clock className="h-10 w-10 text-slate-600 mx-auto" />
                <h3 className="text-base font-semibold text-white">Aucune routine 24/7 configurée</h3>
                <p className="text-xs text-slate-400 max-w-md mx-auto">
                  Activez un modèle ci-dessus ou créez votre propre mission récurrente. Le planificateur Vercel l&apos;exécute automatiquement et livre le résultat dans votre QG.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {routines.map((routine) => {
                  const theme = getAgentTheme(routine.agent_id || routine.agent_name)
                  const latestRun = routine.recentRuns?.[0] ?? null
                  const isRunningNow = runningRoutineId === routine.id
                  const connName = routine.connector_id
                    ? connectors.find((c) => c.id === routine.connector_id)?.name
                    : null
                  return (
                    <div
                      key={routine.id}
                      className={`rounded-2xl border p-5 space-y-4 transition-all ${
                        routine.is_active
                          ? 'border-cyan-500/30 bg-[#070f21]'
                          : 'border-slate-800 bg-slate-950/50 opacity-75'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            className="h-10 w-10 rounded-xl flex items-center justify-center text-sm font-black text-slate-950 shrink-0"
                            style={{ background: theme.hex }}
                          >
                            {routine.agent_name.charAt(0)}
                          </div>
                          <div className="min-w-0">
                            <h3 className="font-bold text-white text-sm truncate">{routine.title}</h3>
                            <p className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                              <span className="text-cyan-300 font-semibold">{routine.agent_name}</span>
                              <span>·</span>
                              <span>
                                {CADENCE_LABELS[routine.cadence]}
                                {routine.cadence === 'weekly' && routine.run_day_of_week != null
                                  ? ` (${DAY_LABELS[routine.run_day_of_week]})`
                                  : ''}
                                {routine.cadence !== 'every_6h' ? ` à ${routine.run_hour_utc}h UTC` : ''}
                              </span>
                            </p>
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                            routine.is_active
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : 'bg-slate-700/50 text-slate-400 border border-slate-600'
                          }`}
                        >
                          {routine.is_active ? 'Active' : 'Pause'}
                        </span>
                      </div>

                      <p className="text-xs text-slate-300 line-clamp-2">{routine.instruction}</p>

                      <div className="grid grid-cols-2 gap-2 text-[11px] rounded-xl bg-slate-950/60 border border-white/5 p-3">
                        <div>
                          <div className="text-slate-500">Prochaine exécution</div>
                          <div className="text-slate-200 font-mono mt-0.5">
                            {new Date(routine.next_run_at).toLocaleString('fr-FR', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500">Exécutions / Sortie</div>
                          <div className="text-slate-200 font-mono mt-0.5 truncate">
                            {routine.run_count} run(s)
                            {connName ? ` → ${connName}` : ''}
                          </div>
                        </div>
                      </div>

                      {routine.last_output_summary && (
                        <div className="text-[11px] text-slate-400 flex items-start gap-1.5">
                          {routine.last_status === 'failed' ? (
                            <AlertCircle size={13} className="text-red-400 shrink-0 mt-0.5" />
                          ) : (
                            <CheckCircle2 size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                          )}
                          <span className="line-clamp-2">{routine.last_output_summary}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/10">
                        <Button
                          type="button"
                          size="sm"
                          disabled={isRunningNow}
                          onClick={() => handleRunRoutineNow(routine)}
                          className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs gap-1.5"
                        >
                          {isRunningNow ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Play size={13} />
                          )}
                          Lancer maintenant
                        </Button>
                        {latestRun && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setViewingRun({ routine, run: latestRun })}
                            className="border-slate-700 text-slate-200 text-xs gap-1.5"
                          >
                            <FileText size={13} />
                            Dernier rapport
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => handleToggleRoutine(routine)}
                          className="border-slate-700 text-slate-300 text-xs gap-1"
                        >
                          {routine.is_active ? <Pause size={13} /> : <Play size={13} />}
                          {routine.is_active ? 'Pause' : 'Activer'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDeleteRoutine(routine.id)}
                          className="ms-auto text-slate-500 hover:text-red-400 hover:bg-red-500/10"
                          aria-label="Supprimer la routine"
                        >
                          <Trash2 size={14} />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal Création Routine */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-lg bg-[#070f21] border border-cyan-500/30 text-white">
          <DialogHeader>
            <DialogTitle>Programmer une Routine 24/7</DialogTitle>
            <DialogDescription className="text-slate-400 text-xs">
              Votre salarié exécutera automatiquement cette mission à la fréquence définie et archivera ses livrables.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateRoutine} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Titre de la routine</Label>
              <Input
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Ex : Veille concurrentielle du lundi"
                className="bg-slate-950 border-slate-700 text-white text-sm"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Salarié IA</Label>
                <select
                  value={formAgentId}
                  onChange={(e) => {
                    const id = e.target.value
                    setFormAgentId(id)
                    const found = agents.find((a) => a.id === id)
                    setFormAgentName(found?.name ?? id.toUpperCase())
                  }}
                  className="w-full h-9 rounded-md bg-slate-950 border border-slate-700 px-2.5 text-xs text-white"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                  {!agents.some((a) => a.id === formAgentId) && (
                    <option value={formAgentId}>{formAgentName}</option>
                  )}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Fréquence</Label>
                <select
                  value={formCadence}
                  onChange={(e) => setFormCadence(e.target.value as AgentRoutine['cadence'])}
                  className="w-full h-9 rounded-md bg-slate-950 border border-slate-700 px-2.5 text-xs text-white"
                >
                  <option value="every_6h">Toutes les 6h</option>
                  <option value="daily">Quotidien</option>
                  <option value="weekly">Hebdomadaire</option>
                  <option value="monthly">Mensuel (1er du mois)</option>
                </select>
              </div>
            </div>

            {formCadence !== 'every_6h' && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs text-slate-300">Heure (UTC)</Label>
                  <Input
                    type="number"
                    min={0}
                    max={23}
                    value={formHourUtc}
                    onChange={(e) => setFormHourUtc(Number(e.target.value))}
                    className="bg-slate-950 border-slate-700 text-white text-sm"
                  />
                </div>
                {formCadence === 'weekly' && (
                  <div className="space-y-1.5">
                    <Label className="text-xs text-slate-300">Jour</Label>
                    <select
                      value={formDayOfWeek}
                      onChange={(e) => setFormDayOfWeek(Number(e.target.value))}
                      className="w-full h-9 rounded-md bg-slate-950 border border-slate-700 px-2.5 text-xs text-white"
                    >
                      {DAY_LABELS.map((label, idx) => (
                        <option key={label} value={idx}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Consigne complète</Label>
              <Textarea
                value={formInstruction}
                onChange={(e) => setFormInstruction(e.target.value)}
                rows={4}
                placeholder="Décrivez précisément le livrable attendu (recherche web, tableau Excel, rapport...)"
                className="bg-slate-950 border-slate-700 text-white text-xs"
                required
              />
            </div>

            <div className="space-y-2 rounded-xl border border-white/10 bg-slate-950/60 p-3">
              <Label className="text-xs text-slate-300">Envoyer le livrable vers un connecteur (optionnel)</Label>
              <select
                value={formConnectorId}
                onChange={(e) => setFormConnectorId(e.target.value)}
                className="w-full h-9 rounded-md bg-slate-900 border border-slate-700 px-2.5 text-xs text-white"
              >
                <option value="">Archiver uniquement dans SantarAI</option>
                {connectors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.provider})
                  </option>
                ))}
              </select>
              {formConnectorId && (
                <label className="flex items-center gap-2 text-xs text-slate-300 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formRequireApproval}
                    onChange={(e) => setFormRequireApproval(e.target.checked)}
                    className="accent-cyan-500"
                  />
                  Exiger ma validation PDG avant l&apos;envoi externe (recommandé)
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} className="border-slate-700 text-xs">
                Annuler
              </Button>
              <Button type="submit" disabled={creating} className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold gap-1.5">
                {creating && <Loader2 size={14} className="animate-spin" />}
                Créer & Planifier
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Dernier Rapport */}
      <Dialog open={Boolean(viewingRun)} onOpenChange={(open) => !open && setViewingRun(null)}>
        <DialogContent className="max-w-3xl max-h-[88vh] flex flex-col bg-[#070f21] border border-cyan-500/30 text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileText size={16} className="text-cyan-400" />
              {viewingRun?.routine.title}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {viewingRun?.routine.agent_name} ·{' '}
              {viewingRun?.run.started_at
                ? new Date(viewingRun.run.started_at).toLocaleString('fr-FR', {
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            {viewingRun?.run.error_message && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
                {viewingRun.run.error_message}
              </div>
            )}
            {viewingRun?.run.image_url && (
              <img
                src={viewingRun.run.image_url}
                alt="Visuel généré"
                className="w-full max-h-72 object-cover rounded-xl border border-white/10"
              />
            )}
            {viewingRun?.run.deliverables && viewingRun.run.deliverables.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {viewingRun.run.deliverables.map((d, i) => (
                  <a
                    key={i}
                    href={d.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300 hover:bg-emerald-500/20"
                  >
                    <FileSpreadsheet size={13} />
                    {d.name}
                    <ExternalLink size={11} />
                  </a>
                ))}
              </div>
            )}
            <div className="rounded-xl border border-white/10 bg-slate-950 p-4 prose prose-invert prose-sm max-w-none">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {viewingRun?.run.output_content || 'Aucun contenu généré.'}
              </ReactMarkdown>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
