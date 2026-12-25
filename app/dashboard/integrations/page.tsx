'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import Link from 'next/link'
import {
  Slack,
  MessageSquare,
  Zap,
  Webhook,
  Workflow,
  CheckCircle2,
  Plus,
  Trash2,
  Send,
  Copy,
  Check,
  Loader2,
  Pause,
  Play,
  ShieldCheck,
  KeyRound,
  AlertCircle,
} from 'lucide-react'
import { useAgents } from '@/contexts/agents-context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { ConnectorProvider } from '@/lib/ai/connectors'

interface ConnectorItem {
  id: string
  provider: ConnectorProvider
  name: string
  config: {
    webhookUrl?: string
    secretPreview?: string
    defaultAgentId?: string
  }
  is_active: boolean
  last_tested_at: string | null
  last_status: string | null
  created_at: string
}

interface ProviderDef {
  id: ConnectorProvider
  name: string
  description: string
  category: string
  color: string
  icon: typeof Zap
  placeholder?: string
  isInbound?: boolean
}

const PROVIDERS: ProviderDef[] = [
  {
    id: 'slack_webhook',
    name: 'Slack',
    description: 'Recevez les rapports et alertes de vos salariés dans un canal Slack (Incoming Webhook).',
    category: 'Communication',
    color: 'text-purple-400',
    icon: Slack,
    placeholder: 'https://hooks.slack.com/services/...',
  },
  {
    id: 'discord_webhook',
    name: 'Discord',
    description: 'Publiez les synthèses Comex et livrables dans un salon Discord d’équipe.',
    category: 'Communication',
    color: 'text-indigo-400',
    icon: MessageSquare,
    placeholder: 'https://discord.com/api/webhooks/...',
  },
  {
    id: 'zapier',
    name: 'Zapier',
    description: 'Connectez Gmail, Google Calendar, HubSpot, Notion ou LinkedIn via un Catch Hook Zapier.',
    category: 'Automatisation',
    color: 'text-orange-400',
    icon: Zap,
    placeholder: 'https://hooks.zapier.com/hooks/catch/...',
  },
  {
    id: 'make',
    name: 'Make (Integromat)',
    description: 'Déclenchez vos scénarios multi-apps Make depuis n’importe quel livrable SantarAI.',
    category: 'Automatisation',
    color: 'text-pink-400',
    icon: Workflow,
    placeholder: 'https://hook.eu1.make.com/...',
  },
  {
    id: 'n8n',
    name: 'n8n',
    description: 'Pilotez vos workflows auto-hébergés ou Cloud n8n en JSON structuré.',
    category: 'Automatisation',
    color: 'text-emerald-400',
    icon: Workflow,
    placeholder: 'https://votre-n8n.com/webhook/...',
  },
  {
    id: 'custom_webhook',
    name: 'Webhook Sortant',
    description: 'Envoyez les livrables de vos agents vers votre API interne ou CRM en HTTPS.',
    category: 'API',
    color: 'text-sky-400',
    icon: Webhook,
    placeholder: 'https://api.votre-entreprise.com/santarai-hook',
  },
  {
    id: 'inbound_webhook',
    name: 'Webhook Entrant (Trigger API)',
    description: 'Déclenchez un salarié IA SantarAI depuis Zapier, Make, votre site web ou votre CRM.',
    category: 'API',
    color: 'text-cyan-400',
    icon: KeyRound,
    isInbound: true,
  },
]

export default function IntegrationsPage() {
  const { agents } = useAgents()
  const [connectors, setConnectors] = useState<ConnectorItem[]>([])
  const [loading, setLoading] = useState(true)
  const [testingId, setTestingId] = useState<string | null>(null)

  // Modal création connecteur
  const [activeProvider, setActiveProvider] = useState<ProviderDef | null>(null)
  const [connName, setConnName] = useState('')
  const [connUrl, setConnUrl] = useState('')
  const [defaultAgentId, setDefaultAgentId] = useState('zen')
  const [saving, setSaving] = useState(false)

  // Modal révélation secret webhook entrant (affiché une seule fois)
  const [revealedSecret, setRevealedSecret] = useState<{
    name: string
    inboundUrl: string
    rawSecret: string
  } | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const fetchConnectors = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/connectors', { credentials: 'include' })
      if (!res.ok) return
      const data = await res.json()
      setConnectors(Array.isArray(data.connectors) ? data.connectors : [])
    } catch {
      toast.error('Impossible de charger vos connecteurs.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchConnectors()
  }, [fetchConnectors])

  const openModalForProvider = (provider: ProviderDef) => {
    setActiveProvider(provider)
    setConnName(provider.name)
    setConnUrl('')
    setDefaultAgentId(agents[0]?.id ?? 'zen')
  }

  const handleSaveConnector = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeProvider) return
    setSaving(true)
    try {
      const res = await fetch('/api/connectors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          provider: activeProvider.id,
          name: connName.trim(),
          webhookUrl: activeProvider.isInbound ? undefined : connUrl.trim(),
          defaultAgentId: activeProvider.isInbound ? defaultAgentId : undefined,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? 'Échec de configuration du connecteur.')
        return
      }
      setActiveProvider(null)
      if (data.rawSecret && data.inboundUrl) {
        setRevealedSecret({
          name: connName.trim(),
          inboundUrl: data.inboundUrl,
          rawSecret: data.rawSecret,
        })
      } else {
        toast.success(`Connecteur "${connName.trim()}" enregistré !`)
      }
      await fetchConnectors()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur réseau')
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async (conn: ConnectorItem) => {
    setTestingId(conn.id)
    try {
      const res = await fetch(`/api/connectors/${conn.id}/test`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) {
        toast.error(`Échec du test (${data.status ?? res.status}) : ${data.statusText ?? 'Vérifiez l’URL'}`)
      } else {
        toast.success(`Test envoyé avec succès vers "${conn.name}" !`)
      }
      await fetchConnectors()
    } catch {
      toast.error('Erreur réseau lors du test.')
    } finally {
      setTestingId(null)
    }
  }

  const handleToggle = async (conn: ConnectorItem) => {
    try {
      const res = await fetch(`/api/connectors/${conn.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ is_active: !conn.is_active }),
      })
      if (!res.ok) {
        toast.error('Modification impossible.')
        return
      }
      await fetchConnectors()
    } catch {
      toast.error('Erreur réseau.')
    }
  }

  const handleDelete = async (conn: ConnectorItem) => {
    if (!window.confirm(`Supprimer le connecteur "${conn.name}" ?`)) return
    try {
      const res = await fetch(`/api/connectors/${conn.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) {
        toast.error('Suppression impossible.')
        return
      }
      toast.success('Connecteur supprimé.')
      await fetchConnectors()
    } catch {
      toast.error('Erreur réseau.')
    }
  }

  const handleCopy = (label: string, value: string) => {
    navigator.clipboard.writeText(value)
    setCopiedKey(label)
    toast.success('Copié dans le presse-papiers !')
    setTimeout(() => setCopiedKey(null), 2000)
  }

  return (
    <div className="p-4 md:p-8 min-h-screen bg-[#020617] text-white pb-24">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 bg-cyan-500/10 border border-cyan-500/20 rounded-full mb-3">
              <Zap size={13} className="text-cyan-400" />
              <span className="text-[11px] font-bold text-cyan-400 tracking-wide uppercase">
                Connecteurs Réels & Webhooks
              </span>
            </div>
            <h1 className="text-2xl md:text-3xl font-bold">Connectez SantarAI à vos outils</h1>
            <p className="text-slate-400 text-sm mt-1">
              Vos salariés IA envoient leurs livrables (après validation PDG) ou peuvent être déclenchés automatiquement depuis vos apps.
            </p>
          </div>
          <Link
            href="/dashboard/automations"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 hover:bg-amber-500/25 text-xs font-bold shrink-0"
          >
            <ShieldCheck size={15} />
            Voir Validations & Routines 24/7
          </Link>
        </div>

        {/* Connecteurs actifs */}
        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Vos connecteurs configurés ({connectors.length})
          </h2>
          {loading ? (
            <div className="py-8 flex items-center gap-2 text-cyan-400 text-sm">
              <Loader2 className="h-4 w-4 animate-spin" /> Chargement…
            </div>
          ) : connectors.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/30 p-6 text-center text-xs text-slate-400">
              Aucun connecteur configuré pour le moment. Choisissez un outil ci-dessous pour relier SantarAI à votre environnement.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {connectors.map((conn) => {
                const def = PROVIDERS.find((p) => p.id === conn.provider)
                const Icon = def?.icon ?? Webhook
                const isInbound = conn.provider === 'inbound_webhook'
                return (
                  <div
                    key={conn.id}
                    className={`rounded-2xl border p-4 space-y-3 ${
                      conn.is_active
                        ? 'border-cyan-500/25 bg-[#070f21]'
                        : 'border-slate-800 bg-slate-950/60 opacity-75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={`h-10 w-10 rounded-xl bg-white/5 flex items-center justify-center shrink-0 ${def?.color ?? 'text-cyan-400'}`}>
                          <Icon size={20} />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-white truncate">{conn.name}</div>
                          <div className="text-[11px] text-slate-400">{def?.name ?? conn.provider}</div>
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase shrink-0 ${
                          conn.is_active
                            ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                            : 'bg-slate-700/50 text-slate-400 border border-slate-600'
                        }`}
                      >
                        <CheckCircle2 size={10} />
                        {conn.is_active ? 'Actif' : 'Pause'}
                      </span>
                    </div>

                    <div className="rounded-lg bg-slate-950 border border-white/5 px-3 py-2 text-[11px] font-mono text-slate-400 truncate">
                      {isInbound
                        ? `POST /api/webhooks/inbound/${conn.id} · Clé ${conn.config?.secretPreview ?? '••••'}`
                        : conn.config?.webhookUrl ?? '—'}
                    </div>

                    {conn.last_status && (
                      <div className="text-[11px] flex items-center gap-1.5 text-slate-400">
                        {conn.last_status === 'ok' || conn.last_status === 'triggered' ? (
                          <CheckCircle2 size={12} className="text-emerald-400" />
                        ) : (
                          <AlertCircle size={12} className="text-amber-400" />
                        )}
                        Dernier état : <span className="font-mono text-slate-300">{conn.last_status}</span>
                        {conn.last_tested_at && (
                          <span>
                            ·{' '}
                            {new Date(conn.last_tested_at).toLocaleString('fr-FR', {
                              dateStyle: 'short',
                              timeStyle: 'short',
                            })}
                          </span>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      {!isInbound && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={testingId === conn.id || !conn.is_active}
                          onClick={() => handleTest(conn)}
                          className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs gap-1.5"
                        >
                          {testingId === conn.id ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Send size={13} />
                          )}
                          Tester
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleToggle(conn)}
                        className="border-slate-700 text-slate-300 text-xs gap-1"
                      >
                        {conn.is_active ? <Pause size={13} /> : <Play size={13} />}
                        {conn.is_active ? 'Pause' : 'Activer'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleDelete(conn)}
                        className="ms-auto text-slate-500 hover:text-red-400 hover:bg-red-500/10"
                        aria-label="Supprimer"
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Catalogue de connecteurs disponibles */}
        <section className="space-y-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
            Ajouter un nouveau connecteur
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {PROVIDERS.map((p) => {
              const Icon = p.icon
              return (
                <div
                  key={p.id}
                  className="rounded-2xl border border-white/10 bg-slate-900/40 hover:border-cyan-500/35 hover:bg-slate-900/70 p-5 transition-all flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between">
                    <div className={`w-11 h-11 rounded-xl bg-white/5 flex items-center justify-center ${p.color}`}>
                      <Icon size={22} />
                    </div>
                    <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
                      {p.category}
                    </span>
                  </div>
                  <div className="flex-1">
                    <h3 className="font-bold text-white mb-1">{p.name}</h3>
                    <p className="text-xs text-slate-400 leading-relaxed">{p.description}</p>
                  </div>
                  <Button
                    type="button"
                    onClick={() => openModalForProvider(p)}
                    className="w-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold gap-1.5"
                  >
                    <Plus size={14} />
                    Configurer
                  </Button>
                </div>
              )
            })}
          </div>
        </section>

        {/* Info passerelle Gmail/Notion/LinkedIn/Calendar */}
        <div className="rounded-2xl border border-indigo-500/20 bg-indigo-500/5 p-5 text-xs text-slate-300 leading-relaxed">
          <strong className="text-indigo-300">Astuce Entreprise :</strong> pour automatiser{' '}
          <strong>Gmail, Google Calendar, Notion, HubSpot ou LinkedIn</strong> dès aujourd&apos;hui sans attendre de validation OAuth, connectez simplement un Catch Hook{' '}
          <strong>Zapier, Make ou n8n</strong> ci-dessus. Vos salariés IA y préparent les actions dans{' '}
          <Link href="/dashboard/automations" className="text-cyan-400 underline">
            Validations PDG
          </Link>{' '}
          avant tout envoi réel.
        </div>
      </div>

      {/* Modal Configuration Connecteur */}
      <Dialog open={Boolean(activeProvider)} onOpenChange={(o) => !o && setActiveProvider(null)}>
        <DialogContent className="max-w-md bg-[#070f21] border border-cyan-500/30 text-white">
          <DialogHeader>
            <DialogTitle>Configurer {activeProvider?.name}</DialogTitle>
            <DialogDescription className="text-xs text-slate-400">
              {activeProvider?.description}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveConnector} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs text-slate-300">Nom du connecteur</Label>
              <Input
                value={connName}
                onChange={(e) => setConnName(e.target.value)}
                placeholder="Ex : Slack #direction"
                className="bg-slate-950 border-slate-700 text-white text-sm"
                required
              />
            </div>

            {activeProvider?.isInbound ? (
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">Salarié IA déclenché par défaut</Label>
                <select
                  value={defaultAgentId}
                  onChange={(e) => setDefaultAgentId(e.target.value)}
                  className="w-full h-9 rounded-md bg-slate-950 border border-slate-700 px-2.5 text-xs text-white"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.role})
                    </option>
                  ))}
                  {agents.length === 0 && <option value="zen">ZEN (Assistant Général)</option>}
                </select>
                <p className="text-[11px] text-slate-400">
                  Une clé secrète unique sera générée et affichée une seule fois juste après la création.
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-300">URL Webhook (HTTPS obligatoire)</Label>
                <Input
                  type="url"
                  value={connUrl}
                  onChange={(e) => setConnUrl(e.target.value)}
                  placeholder={activeProvider?.placeholder ?? 'https://...'}
                  className="bg-slate-950 border-slate-700 text-white text-sm font-mono"
                  required
                />
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setActiveProvider(null)} className="border-slate-700 text-xs">
                Annuler
              </Button>
              <Button type="submit" disabled={saving} className="bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold gap-1.5">
                {saving && <Loader2 size={14} className="animate-spin" />}
                Enregistrer
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Secret Webhook Entrant */}
      <Dialog open={Boolean(revealedSecret)} onOpenChange={(o) => !o && setRevealedSecret(null)}>
        <DialogContent className="max-w-xl bg-[#070f21] border border-emerald-500/40 text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-300">
              <KeyRound size={18} />
              Clé Webhook Entrant — {revealedSecret?.name}
            </DialogTitle>
            <DialogDescription className="text-xs text-amber-300">
              Copiez cette clé secrète maintenant : par sécurité, seul son empreinte SHA-256 est stockée en base.
            </DialogDescription>
          </DialogHeader>
          {revealedSecret && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-400">Endpoint POST</Label>
                <div className="flex gap-2">
                  <Input readOnly value={revealedSecret.inboundUrl} className="bg-slate-950 border-slate-700 font-mono text-xs" />
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    onClick={() => handleCopy('url', revealedSecret.inboundUrl)}
                    className="border-slate-700 shrink-0"
                  >
                    {copiedKey === 'url' ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-slate-400">Clé secrète (Header Bearer)</Label>
                <div className="flex gap-2">
                  <Input readOnly value={revealedSecret.rawSecret} className="bg-slate-950 border-emerald-500/40 font-mono text-xs text-emerald-300" />
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    onClick={() => handleCopy('secret', revealedSecret.rawSecret)}
                    className="border-slate-700 shrink-0"
                  >
                    {copiedKey === 'secret' ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-slate-400">Exemple d&apos;appel (curl)</Label>
                <pre className="rounded-xl bg-slate-950 border border-white/10 p-3 text-[11px] font-mono text-cyan-200 overflow-x-auto">
{`curl -X POST "${revealedSecret.inboundUrl}" \\
  -H "Authorization: Bearer ${revealedSecret.rawSecret}" \\
  -H "Content-Type: application/json" \\
  -d '{"prompt": "Analyse cette demande client et prépare une réponse", "title": "Lead entrant"}'`}
                </pre>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
