'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Search,
  MessageSquare,
  Bell,
  Globe,
  ChevronDown,
  Rocket,
  ShieldCheck,
  Folder,
  Users,
  ArrowRight,
  Workflow,
} from 'lucide-react'
import { useAgentStore } from '@/stores/useAgentStore'
import { useAgents } from '@/contexts/agents-context'
import { useAuth } from '@/contexts/auth-context'
import { useLanguage } from '@/components/providers/LanguageProvider'
import { translations, LANG_OPTIONS } from '@/lib/i18n'
import type { Language } from '@/lib/i18n'
import type { LivePendingApprovalSummary, LiveTaskQueueItem } from '@/app/api/hq/live-state/route'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'

const QUICK_PAGES = [
  { label: 'Vue QG (Salle de Travail 3D)', href: '/dashboard' },
  { label: 'Mes Projets', href: '/dashboard/projects' },
  { label: 'Mes Salariés', href: '/dashboard/agents' },
  { label: 'Recrutement', href: '/dashboard/recrutement' },
  { label: 'Automatisations & Validations PDG', href: '/dashboard/automations' },
  { label: 'Intégrations & Webhooks', href: '/dashboard/integrations' },
  { label: 'Ressources (Cerveau RAG)', href: '/dashboard/resources' },
  { label: 'Archives des Missions', href: '/dashboard/missions' },
  { label: 'Gestion Budgétaire', href: '/dashboard/wallet' },
  { label: 'Paramètres Entreprise', href: '/dashboard/settings' },
]

export default function DashboardHeader() {
  const router = useRouter()
  const { user } = useAuth()
  const { agents } = useAgents()
  const [mounted, setMounted] = useState(false)
  const { setSelectedAgent, setChatOpen } = useAgentStore()
  const { currentLang, setLanguage } = useLanguage()
  const t = translations[currentLang] ?? translations.fr
  const [langMenuOpen, setLangMenuOpen] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)

  // Recherche globale interactive
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchWrapRef = useRef<HTMLDivElement>(null)

  // Données live pour notifications + recherche tâches
  const [pendingApprovals, setPendingApprovals] = useState<LivePendingApprovalSummary[]>([])
  const [activeTasks, setActiveTasks] = useState<LiveTaskQueueItem[]>([])
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0)
  const [workingCount, setWorkingCount] = useState(0)

  const isRTL = currentLang === 'ar'

  useEffect(() => {
    setMounted(true)
  }, [])

  const fetchHeaderLive = useCallback(async () => {
    if (!user?.id) return
    try {
      const res = await fetch('/api/hq/live-state', {
        credentials: 'include',
        cache: 'no-store',
      })
      if (!res.ok) return
      const data = await res.json()
      setPendingApprovals(Array.isArray(data.pendingApprovals) ? data.pendingApprovals : [])
      setActiveTasks(Array.isArray(data.tasksQueue) ? data.tasksQueue : [])
      setPendingApprovalsCount(Number(data.metrics?.pendingApprovalsCount ?? 0))
      setWorkingCount(Number(data.metrics?.workingCount ?? 0))
    } catch {
      // Non bloquant
    }
  }, [user?.id])

  useEffect(() => {
    if (!user?.id) return
    fetchHeaderLive()
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      fetchHeaderLive()
    }, 20000)
    return () => clearInterval(id)
  }, [user?.id, fetchHeaderLive])

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false)
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [])

  const totalNotifBadge = pendingApprovalsCount + workingCount

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) {
      return {
        pages: QUICK_PAGES.slice(0, 5),
        matchedAgents: (agents ?? []).slice(0, 4),
        matchedTasks: activeTasks.slice(0, 3),
      }
    }
    return {
      pages: QUICK_PAGES.filter((p) => p.label.toLowerCase().includes(q)).slice(0, 5),
      matchedAgents: (agents ?? [])
        .filter(
          (a) =>
            a.name.toLowerCase().includes(q) || a.role.toLowerCase().includes(q)
        )
        .slice(0, 5),
      matchedTasks: activeTasks
        .filter(
          (tk) =>
            tk.title.toLowerCase().includes(q) || tk.agentName.toLowerCase().includes(q)
        )
        .slice(0, 5),
    }
  }, [searchQuery, agents, activeTasks])

  const openAgentChat = (agent: { id: string; name: string; role: string }) => {
    setSelectedAgent({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      category: '',
      description: '',
      price: 0,
      tokens: 0,
      systemPrompt: `Tu es ${agent.name}, ${agent.role}. Tu exécutes les directives du PDG avec précision.`,
    })
    setChatOpen(true)
    setSearchOpen(false)
    setSearchQuery('')
  }

  return (
    <header className="h-16 border-b border-white/5 flex items-center justify-between px-4 md:px-6 bg-[#020617]/80 backdrop-blur-md z-40 sticky top-0">
      {/* Recherche globale interactive */}
      <div ref={searchWrapRef} className="relative flex items-center gap-2 text-slate-400 text-sm">
        <Search size={16} className="shrink-0" />
        <input
          type="text"
          value={searchQuery}
          onFocus={() => {
            setSearchOpen(true)
            fetchHeaderLive()
          }}
          onChange={(e) => {
            setSearchQuery(e.target.value)
            setSearchOpen(true)
          }}
          placeholder={t.header.searchPlaceholder}
          className="bg-transparent outline-none w-32 md:w-64 placeholder:text-slate-600 text-xs md:text-sm text-white"
        />

        {searchOpen && (
          <div
            className={`absolute top-full mt-3 w-72 sm:w-96 rounded-xl border border-cyan-500/25 bg-[#070f21] shadow-2xl overflow-hidden z-50 ${
              isRTL ? 'right-0' : 'left-0'
            }`}
          >
            <div className="max-h-96 overflow-y-auto p-2 space-y-2">
              {searchResults.matchedAgents.length > 0 && (
                <div>
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Users size={11} /> Salariés IA
                  </div>
                  {searchResults.matchedAgents.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => openAgentChat(a)}
                      className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-white/5 text-left text-xs"
                    >
                      <span className="text-white font-semibold truncate">
                        {a.name} <span className="text-slate-400 font-normal">· {a.role}</span>
                      </span>
                      <MessageSquare size={12} className="text-cyan-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}

              {searchResults.matchedTasks.length > 0 && (
                <div>
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Folder size={11} /> Tâches actives
                  </div>
                  {searchResults.matchedTasks.map((tk) => (
                    <button
                      key={tk.id}
                      type="button"
                      onClick={() => {
                        setSearchOpen(false)
                        setSearchQuery('')
                        router.push(tk.projectId ? `/dashboard/projects/${tk.projectId}` : '/dashboard/projects')
                      }}
                      className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-white/5 text-left text-xs gap-2"
                    >
                      <span className="text-slate-200 truncate">{tk.title}</span>
                      <span className="text-[10px] font-mono text-cyan-400 shrink-0">{tk.agentName}</span>
                    </button>
                  ))}
                </div>
              )}

              {searchResults.pages.length > 0 && (
                <div>
                  <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Workflow size={11} /> Navigation
                  </div>
                  {searchResults.pages.map((p) => (
                    <button
                      key={p.href}
                      type="button"
                      onClick={() => {
                        setSearchOpen(false)
                        setSearchQuery('')
                        router.push(p.href)
                      }}
                      className="w-full flex items-center justify-between px-2.5 py-2 rounded-lg hover:bg-white/5 text-left text-xs text-slate-300 hover:text-white"
                    >
                      <span>{p.label}</span>
                      <ArrowRight size={12} className="text-slate-500" />
                    </button>
                  ))}
                </div>
              )}

              {searchResults.pages.length === 0 &&
                searchResults.matchedAgents.length === 0 &&
                searchResults.matchedTasks.length === 0 && (
                  <p className="px-3 py-4 text-xs text-slate-500 text-center">Aucun résultat.</p>
                )}
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 md:gap-4">
        {/* Sélecteur de langue */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setLangMenuOpen((o) => !o)}
            onBlur={() => setTimeout(() => setLangMenuOpen(false), 150)}
            className="flex items-center gap-1.5 px-2.5 py-2.5 min-h-[44px] rounded-lg border border-white/10 hover:border-white/20 text-slate-400 hover:text-white transition-colors text-xs"
            aria-label="Sélectionner la langue"
            aria-haspopup="listbox"
            aria-expanded={langMenuOpen}
          >
            <Globe size={14} aria-hidden />
            <span>{LANG_OPTIONS.find((o) => o.code === currentLang)?.flag ?? '🇫🇷'}</span>
            <span className="font-medium">{LANG_OPTIONS.find((o) => o.code === currentLang)?.label ?? 'FR'}</span>
            <ChevronDown size={12} className={`opacity-70 transition-transform ${langMenuOpen ? 'rotate-180' : ''}`} aria-hidden />
          </button>
          <div
            className={`absolute top-full mt-1 min-w-[120px] py-1 bg-[#0A0A0F] border border-white/10 rounded-lg shadow-xl transition-all z-50 ${
              isRTL ? 'left-0' : 'right-0'
            } ${langMenuOpen ? 'opacity-100 visible' : 'opacity-0 invisible pointer-events-none'}`}
          >
            {LANG_OPTIONS.map((opt) => (
              <button
                key={opt.code}
                type="button"
                onClick={() => {
                  setLanguage(opt.code as Language)
                  setLangMenuOpen(false)
                }}
                className={`w-full flex items-center gap-2 px-3 py-2 text-start text-xs hover:bg-white/10 transition-colors ${
                  currentLang === opt.code ? 'text-blue-400 bg-blue-500/10' : 'text-slate-300'
                }`}
              >
                <span>{opt.flag}</span>
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setSelectedAgent(null)
            setChatOpen(true)
          }}
          className="p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-white transition-colors rounded-lg hover:bg-white/5"
          aria-label={t.header.openChat}
        >
          <MessageSquare size={18} />
        </button>

        {mounted ? (
          <DropdownMenu
            open={notifOpen}
            onOpenChange={(open) => {
              setNotifOpen(open)
              if (open) fetchHeaderLive()
            }}
          >
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="relative p-2.5 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-white transition-colors rounded-lg hover:bg-white/5 focus:outline-none focus:ring-2 focus:ring-indigo-500/50"
                aria-label={t.header.notifications}
              >
                <Bell size={18} />
                {totalNotifBadge > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-[16px] h-[16px] px-1 flex items-center justify-center text-[10px] font-bold bg-amber-500 text-slate-950 rounded-full border border-[#020617]">
                    {totalNotifBadge > 99 ? '99+' : totalNotifBadge}
                  </span>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={8}
              className="w-80 bg-[#0A0F1E] border-cyan-500/20 text-slate-200 shadow-xl shadow-black/40"
            >
              <DropdownMenuLabel className="text-sm font-semibold text-white py-2 flex items-center justify-between">
                <span>Centre de Notifications</span>
                {pendingApprovalsCount > 0 && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300">
                    {pendingApprovalsCount} validation{pendingApprovalsCount > 1 ? 's' : ''}
                  </span>
                )}
              </DropdownMenuLabel>
              <DropdownMenuSeparator className="bg-white/10" />
              <div className="py-1 space-y-1 max-h-80 overflow-y-auto">
                {pendingApprovals.map((pa) => (
                  <Link
                    key={pa.id}
                    href="/dashboard/automations"
                    onClick={() => setNotifOpen(false)}
                    className="flex gap-3 px-3 py-2.5 hover:bg-amber-500/10 rounded-lg cursor-pointer transition-colors"
                  >
                    <ShieldCheck size={17} className="text-amber-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{pa.title}</p>
                      <p className="text-[11px] text-amber-300/80 mt-0.5">
                        {pa.agentName} attend votre validation
                      </p>
                    </div>
                  </Link>
                ))}
                {activeTasks.slice(0, 3).map((tk) => (
                  <Link
                    key={tk.id}
                    href={tk.projectId ? `/dashboard/projects/${tk.projectId}` : '/dashboard/projects'}
                    onClick={() => setNotifOpen(false)}
                    className="flex gap-3 px-3 py-2.5 hover:bg-white/5 rounded-lg cursor-pointer transition-colors"
                  >
                    <Rocket size={16} className="text-cyan-400 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-white truncate">{tk.title}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                        {tk.agentName} · {tk.status === 'in_progress' ? 'En production' : 'En attente'}
                      </p>
                    </div>
                  </Link>
                ))}
                {pendingApprovals.length === 0 && activeTasks.length === 0 && (
                  <p className="px-3 py-5 text-xs text-slate-500 text-center">Aucune notification en attente.</p>
                )}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <button
            type="button"
            className="relative p-2.5 text-slate-400 rounded-lg min-w-[44px] min-h-[44px] flex items-center justify-center"
            aria-label={t.header.notifications}
          >
            <Bell size={18} />
          </button>
        )}
      </div>
    </header>
  )
}
