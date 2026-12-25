import { NextResponse } from 'next/server'
import { MARKET_CATALOG } from '@/lib/catalog'
import { MARKET_AGENTS } from '@/data/marketAgents'
import { resolveCanonicalAgentId } from '@/lib/ai/company-brain'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export interface LiveAgentTelemetry {
  canonicalId: string
  name: string
  role: string
  status: 'Working' | 'Standby'
  xp: number
  level: number
  tasksCompleted: number
  efficiency: number
  activeTask: {
    id: string
    title: string
    projectId: string | null
    missionId: string | null
    currentStepLabel: string | null
    currentStepTool: string | null
    completedSteps: number
    totalSteps: number
    progress: number
    updatedAt: string | null
  } | null
  lastCompletedTask: {
    id: string
    title: string
    projectId: string | null
    deliverablesCount: number
    imageUrl: string | null
    updatedAt: string | null
  } | null
}

export interface LiveWorkroomEvent {
  id: string
  type: 'step' | 'task_done' | 'deliverable' | 'boardroom' | 'approval' | 'routine'
  agentName: string
  title: string
  detail: string
  projectId?: string | null
  href?: string | null
  timestamp: string
}

export interface LiveTaskQueueItem {
  id: string
  title: string
  status: 'pending' | 'in_progress' | 'working' | 'done' | string
  agentName: string
  agentRole: string
  projectId: string | null
  missionId: string | null
  currentStepLabel: string | null
  deliverablesCount: number
  updatedAt: string | null
}

export interface LiveDashboardMetrics {
  workingCount: number
  completedMissions: number
  totalMissions: number
  completedTasks: number
  totalTasks: number
  successRate: number
  hoursSaved: number
  estimatedValueEur: number
  synergyIndex: number
  totalDeliverables: number
  pendingApprovalsCount: number
  activeRoutinesCount: number
  activeProjectsCount: number
}

export interface LivePendingApprovalSummary {
  id: string
  agentName: string
  actionType: string
  title: string
  createdAt: string
}

/**
 * GET /api/hq/live-state
 * Source de vérité temps réel unique du Dashboard QG, de la Salle de Travail 3D et du Header.
 */
export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
  }

  try {
    const [
      { data: agentRows },
      { data: userAgentRows },
      { data: taskRows },
      { data: missionRows },
      { data: projectRows },
      { data: boardroomRows },
      { data: pendingActionsRows },
      { count: pendingApprovalsExactCount },
      { count: activeRoutinesExactCount },
      { data: routineRows },
    ] = await Promise.all([
      admin
        .from('agents')
        .select('id, name, role, status, xp, level, tasks_completed, efficiency')
        .eq('user_id', user.id),
      admin.from('user_agents').select('agent_id').eq('user_id', user.id),
      admin
        .from('tasks')
        .select(
          'id, title, status, agent_id, mission_id, project_id, execution_steps, deliverables, image_url, updated_at, created_at'
        )
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })
        .limit(80),
      admin
        .from('missions')
        .select('id, title, agent_id, agent_name, project_id, status, cost, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(100),
      admin
        .from('projects')
        .select('id, name, progress, status')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(30),
      admin
        .from('boardroom_sessions')
        .select('id, objective, participant_ids, status, project_id, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(5),
      admin
        .from('pending_actions')
        .select('id, agent_name, action_type, title, created_at')
        .eq('user_id', user.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false })
        .limit(6),
      admin
        .from('pending_actions')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('status', 'pending'),
      admin
        .from('agent_routines')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('is_active', true),
      admin
        .from('agent_routines')
        .select('id, title, agent_name, last_run_at, last_status, last_output_summary')
        .eq('user_id', user.id)
        .not('last_run_at', 'is', null)
        .order('last_run_at', { ascending: false })
        .limit(5),
    ])

    const allCatalog = [...MARKET_CATALOG, ...(MARKET_AGENTS || [])]
    const missionMap = new Map<
      string,
      { agent_name?: string | null; project_id?: string | null; agent_id?: string | null }
    >()
    for (const m of missionRows ?? []) {
      missionMap.set(String(m.id), {
        agent_name: m.agent_name,
        project_id: m.project_id,
        agent_id: m.agent_id,
      })
    }

    const agentRowById = new Map<string, (typeof agentRows extends Array<infer T> | null ? T : never)>()
    const agentRowByCanonical = new Map<
      string,
      (typeof agentRows extends Array<infer T> | null ? T : never)
    >()
    for (const row of agentRows ?? []) {
      agentRowById.set(String(row.id), row)
      const cId = resolveCanonicalAgentId(row.name) ?? String(row.name ?? row.id).toLowerCase()
      agentRowByCanonical.set(cId, row)
    }

    const resolveTaskCanonical = (task: {
      agent_id?: string | null
      mission_id?: string | null
    }): { canonicalId: string; displayName: string; role: string; projectId: string | null } => {
      const m = task.mission_id ? missionMap.get(String(task.mission_id)) : null
      const projectId = m?.project_id ? String(m.project_id) : null
      if (m?.agent_name) {
        const cId = resolveCanonicalAgentId(m.agent_name) ?? m.agent_name.toLowerCase()
        const cat = allCatalog.find((c) => c.id.toLowerCase() === cId || c.name.toLowerCase() === cId)
        return {
          canonicalId: cId,
          displayName: String(m.agent_name),
          role: cat?.role ?? 'Salarié IA',
          projectId,
        }
      }
      if (task.agent_id) {
        const byUuid = agentRowById.get(String(task.agent_id))
        if (byUuid?.name) {
          const cId = resolveCanonicalAgentId(byUuid.name) ?? byUuid.name.toLowerCase()
          return {
            canonicalId: cId,
            displayName: String(byUuid.name),
            role: String(byUuid.role ?? 'Salarié IA'),
            projectId,
          }
        }
        const cId = resolveCanonicalAgentId(task.agent_id) ?? String(task.agent_id).toLowerCase()
        const cat = allCatalog.find((c) => c.id.toLowerCase() === cId || c.name.toLowerCase() === cId)
        return {
          canonicalId: cId,
          displayName: cat?.name ?? String(task.agent_id),
          role: cat?.role ?? 'Salarié IA',
          projectId,
        }
      }
      return { canonicalId: 'zen', displayName: 'ZEN', role: 'Assistant Général', projectId }
    }

    const telemetryByCanonical: Record<string, LiveAgentTelemetry> = {}

    const ensureTelemetry = (rawId: string): LiveAgentTelemetry => {
      const cId = resolveCanonicalAgentId(rawId) ?? rawId.toLowerCase()
      if (telemetryByCanonical[cId]) return telemetryByCanonical[cId]
      const cat = allCatalog.find((c) => c.id.toLowerCase() === cId || c.name.toLowerCase() === cId)
      const dbRow = agentRowByCanonical.get(cId) ?? agentRowById.get(rawId)
      const xp = Number(dbRow?.xp ?? 0)
      const level = Number(dbRow?.level ?? Math.max(1, Math.floor(xp / 100) + 1))
      const entry: LiveAgentTelemetry = {
        canonicalId: cId,
        name: dbRow?.name ?? cat?.name ?? rawId.toUpperCase(),
        role: dbRow?.role ?? cat?.role ?? 'Salarié IA',
        status: 'Standby',
        xp,
        level,
        tasksCompleted: Number(dbRow?.tasks_completed ?? 0),
        efficiency: Number(dbRow?.efficiency ?? 85),
        activeTask: null,
        lastCompletedTask: null,
      }
      telemetryByCanonical[cId] = entry
      return entry
    }

    for (const ua of userAgentRows ?? []) {
      ensureTelemetry(String(ua.agent_id))
    }
    for (const ar of agentRows ?? []) {
      ensureTelemetry(String(ar.name ?? ar.id))
    }

    let totalDoneTasks = 0
    let totalDeliverables = 0
    const activeDepartmentIds = new Set<string>()
    const recentFeed: LiveWorkroomEvent[] = []
    const tasksQueue: LiveTaskQueueItem[] = []

    for (const task of taskRows ?? []) {
      const {
        canonicalId,
        displayName,
        role: agentRole,
        projectId: missionProjectId,
      } = resolveTaskCanonical(task)
      const entry = ensureTelemetry(canonicalId)
      const effectiveProjectId =
        (typeof task.project_id === 'string' && task.project_id) || missionProjectId

      const steps = Array.isArray(task.execution_steps)
        ? (task.execution_steps as Array<{
            id?: string
            tool?: string
            label?: string
            status?: string
            summary?: string
            timestamp?: string
          }>)
        : []
      const deliverables = Array.isArray(task.deliverables)
        ? (task.deliverables as Array<{ name?: string; format?: string }>)
        : []

      totalDeliverables += deliverables.length

      const runningStep =
        [...steps].reverse().find((s) => s.status === 'running') ?? steps[steps.length - 1]

      // Construire la file de tâches réelle (priorité in_progress / pending, sinon plus récentes)
      if (task.status !== 'done' && tasksQueue.length < 8) {
        tasksQueue.push({
          id: String(task.id),
          title: String(task.title ?? 'Tâche'),
          status: String(task.status ?? 'pending'),
          agentName: displayName,
          agentRole,
          projectId: effectiveProjectId,
          missionId: typeof task.mission_id === 'string' ? task.mission_id : null,
          currentStepLabel: runningStep?.label ?? null,
          deliverablesCount: deliverables.length,
          updatedAt: task.updated_at ? String(task.updated_at) : null,
        })
      }

      if (task.status === 'in_progress' || task.status === 'working') {
        entry.status = 'Working'
        activeDepartmentIds.add(canonicalId)
        if (!entry.activeTask) {
          const completedSteps = steps.filter((s) => s.status === 'completed').length
          const totalSteps = Math.max(steps.length, 3)
          const progress = Math.min(95, Math.max(12, Math.round((completedSteps / totalSteps) * 100)))

          entry.activeTask = {
            id: String(task.id),
            title: String(task.title ?? 'Mission en cours'),
            projectId: effectiveProjectId,
            missionId: typeof task.mission_id === 'string' ? task.mission_id : null,
            currentStepLabel: runningStep?.label ?? 'Exécution autonome en cours…',
            currentStepTool: runningStep?.tool ?? 'synthesize',
            completedSteps,
            totalSteps,
            progress,
            updatedAt: task.updated_at ? String(task.updated_at) : null,
          }

          recentFeed.push({
            id: `live-${task.id}`,
            type: 'step',
            agentName: displayName,
            title: String(task.title ?? 'Tâche en cours'),
            detail: runningStep?.label ?? 'Travail autonome actif',
            projectId: effectiveProjectId,
            href: effectiveProjectId ? `/dashboard/projects/${effectiveProjectId}` : null,
            timestamp: String(task.updated_at ?? task.created_at ?? new Date().toISOString()),
          })
        }
      } else if (task.status === 'done') {
        totalDoneTasks += 1
        if (entry.tasksCompleted < 1) {
          entry.tasksCompleted += 1
        }
        if (!entry.lastCompletedTask) {
          entry.lastCompletedTask = {
            id: String(task.id),
            title: String(task.title ?? 'Livrable'),
            projectId: effectiveProjectId,
            deliverablesCount: deliverables.length,
            imageUrl: typeof task.image_url === 'string' ? task.image_url : null,
            updatedAt: task.updated_at ? String(task.updated_at) : null,
          }
        }
        if (recentFeed.length < 14) {
          recentFeed.push({
            id: `done-${task.id}`,
            type: deliverables.length > 0 ? 'deliverable' : 'task_done',
            agentName: displayName,
            title: String(task.title ?? 'Livrable terminé'),
            detail:
              deliverables.length > 0
                ? `${deliverables.length} livrable(s) généré(s) (${deliverables
                    .map((d) => d.format?.toUpperCase())
                    .filter(Boolean)
                    .join(', ')})`
                : 'Livrable validé et enregistré',
            projectId: effectiveProjectId,
            href: effectiveProjectId ? `/dashboard/projects/${effectiveProjectId}` : '/dashboard/missions',
            timestamp: String(task.updated_at ?? task.created_at ?? new Date().toISOString()),
          })
        }
      }
    }

    for (const pa of pendingActionsRows ?? []) {
      recentFeed.push({
        id: `pa-${pa.id}`,
        type: 'approval',
        agentName: String(pa.agent_name ?? 'SALARIÉ'),
        title: String(pa.title ?? 'Validation requise'),
        detail: 'Action externe en attente de validation PDG',
        href: '/dashboard/automations',
        timestamp: String(pa.created_at ?? new Date().toISOString()),
      })
    }

    for (const rt of routineRows ?? []) {
      if (rt.last_run_at) {
        recentFeed.push({
          id: `rt-${rt.id}`,
          type: 'routine',
          agentName: String(rt.agent_name ?? 'ROUTINE'),
          title: `[Routine] ${String(rt.title ?? '')}`,
          detail: String(rt.last_output_summary ?? (rt.last_status === 'completed' ? 'Exécutée avec succès' : 'Échec')),
          href: '/dashboard/automations',
          timestamp: String(rt.last_run_at),
        })
      }
    }

    for (const br of boardroomRows ?? []) {
      recentFeed.push({
        id: `br-${br.id}`,
        type: 'boardroom',
        agentName: 'COMEX',
        title: String(br.objective ?? 'Réunion stratégique').slice(0, 70),
        detail: br.project_id
          ? 'Déployé en projet actif'
          : br.status === 'completed'
            ? 'PV & Plan prêts'
            : 'Réunion en cours',
        projectId: br.project_id ? String(br.project_id) : null,
        href: br.project_id ? `/dashboard/projects/${br.project_id}` : null,
        timestamp: String(br.created_at ?? new Date().toISOString()),
      })
    }

    recentFeed.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())

    const workingCount = Object.values(telemetryByCanonical).filter(
      (a) => a.status === 'Working'
    ).length
    const totalMissions = (missionRows ?? []).length
    const completedMissions = (missionRows ?? []).filter((m) => m.status === 'completed').length
    const totalTasks = (taskRows ?? []).length
    const tokensConsumed = (missionRows ?? []).reduce((sum, m) => sum + Number(m.cost ?? 0), 0)
    const hoursSaved = Math.round((totalDoneTasks * 2.5 + completedMissions * 1.5) * 10) / 10
    const estimatedValueEur = Math.round(tokensConsumed * 0.0002 + hoursSaved * 45)
    const successRate = totalMissions > 0 ? Math.round((completedMissions / totalMissions) * 100) : 0
    const activeProjectsCount = (projectRows ?? []).filter((p) => (p.progress ?? 0) < 100).length
    const synergyIndex = Math.min(
      100,
      50 + activeDepartmentIds.size * 15 + (activeRoutinesExactCount ?? 0) * 5
    )

    const metrics: LiveDashboardMetrics = {
      workingCount,
      completedMissions,
      totalMissions,
      completedTasks: totalDoneTasks,
      totalTasks,
      successRate,
      hoursSaved,
      estimatedValueEur,
      synergyIndex,
      totalDeliverables,
      pendingApprovalsCount: pendingApprovalsExactCount ?? 0,
      activeRoutinesCount: activeRoutinesExactCount ?? 0,
      activeProjectsCount,
    }

    const pendingApprovals: LivePendingApprovalSummary[] = (pendingActionsRows ?? []).map((p) => ({
      id: String(p.id),
      agentName: String(p.agent_name ?? 'Salarié IA'),
      actionType: String(p.action_type ?? 'send_webhook'),
      title: String(p.title ?? 'Action proposée'),
      createdAt: String(p.created_at ?? new Date().toISOString()),
    }))

    return NextResponse.json(
      {
        agents: telemetryByCanonical,
        summary: {
          workingCount,
          totalDoneTasks,
          totalDeliverables,
          activeProjectsCount,
          totalProjectsCount: (projectRows ?? []).length,
        },
        metrics,
        tasksQueue,
        pendingApprovals,
        recentFeed: recentFeed.slice(0, 15),
        recentBoardrooms: boardroomRows ?? [],
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (err) {
    console.error('[hq/live-state] error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    )
  }
}
