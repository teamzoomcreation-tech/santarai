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
  type: 'step' | 'task_done' | 'deliverable' | 'boardroom'
  agentName: string
  title: string
  detail: string
  projectId?: string | null
  timestamp: string
}

/**
 * GET /api/hq/live-state
 * Retourne la télémétrie temps réel de la Salle de Travail 3D :
 * agents actifs, tâches en cours, étapes d'outils live, livrables produits, XP/niveaux réels et réunions Comex.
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
    ] = await Promise.all([
      admin
        .from('agents')
        .select('id, name, role, status, xp, level, tasks_completed, efficiency')
        .eq('user_id', user.id),
      admin
        .from('user_agents')
        .select('agent_id')
        .eq('user_id', user.id),
      admin
        .from('tasks')
        .select(
          'id, title, status, agent_id, mission_id, project_id, execution_steps, deliverables, image_url, updated_at, created_at'
        )
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })
        .limit(50),
      admin
        .from('missions')
        .select('id, title, agent_id, agent_name, project_id, status')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(50),
      admin
        .from('projects')
        .select('id, name, progress, status')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(20),
      admin
        .from('boardroom_sessions')
        .select('id, objective, participant_ids, status, project_id, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(5),
    ])

    const allCatalog = [...MARKET_CATALOG, ...(MARKET_AGENTS || [])]
    const missionMap = new Map<string, { agent_name?: string | null; project_id?: string | null; agent_id?: string | null }>()
    for (const m of missionRows ?? []) {
      missionMap.set(String(m.id), {
        agent_name: m.agent_name,
        project_id: m.project_id,
        agent_id: m.agent_id,
      })
    }

    const agentRowById = new Map<string, (typeof agentRows extends Array<infer T> | null ? T : never)>()
    const agentRowByCanonical = new Map<string, (typeof agentRows extends Array<infer T> | null ? T : never)>()
    for (const row of agentRows ?? []) {
      agentRowById.set(String(row.id), row)
      const cId = resolveCanonicalAgentId(row.name) ?? String(row.name ?? row.id).toLowerCase()
      agentRowByCanonical.set(cId, row)
    }

    const resolveTaskCanonical = (task: {
      agent_id?: string | null
      mission_id?: string | null
    }): { canonicalId: string; displayName: string; projectId: string | null } => {
      const m = task.mission_id ? missionMap.get(String(task.mission_id)) : null
      const projectId = (m?.project_id ? String(m.project_id) : null) ?? null
      if (m?.agent_name) {
        const cId = resolveCanonicalAgentId(m.agent_name) ?? m.agent_name.toLowerCase()
        return { canonicalId: cId, displayName: String(m.agent_name), projectId }
      }
      if (task.agent_id) {
        const byUuid = agentRowById.get(String(task.agent_id))
        if (byUuid?.name) {
          const cId = resolveCanonicalAgentId(byUuid.name) ?? byUuid.name.toLowerCase()
          return { canonicalId: cId, displayName: String(byUuid.name), projectId }
        }
        const cId = resolveCanonicalAgentId(task.agent_id) ?? String(task.agent_id).toLowerCase()
        const cat = allCatalog.find((c) => c.id.toLowerCase() === cId || c.name.toLowerCase() === cId)
        return { canonicalId: cId, displayName: cat?.name ?? String(task.agent_id), projectId }
      }
      return { canonicalId: 'zen', displayName: 'ZEN', projectId }
    }

    // Construire la map de télémétrie par canonicalId
    const telemetryByCanonical: Record<string, LiveAgentTelemetry> = {}

    const ensureTelemetry = (rawId: string): LiveAgentTelemetry => {
      const cId = resolveCanonicalAgentId(rawId) ?? rawId.toLowerCase()
      if (telemetryByCanonical[cId]) return telemetryByCanonical[cId]
      const cat = allCatalog.find(
        (c) => c.id.toLowerCase() === cId || c.name.toLowerCase() === cId
      )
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
    const recentFeed: LiveWorkroomEvent[] = []

    for (const task of taskRows ?? []) {
      const { canonicalId, displayName, projectId: missionProjectId } = resolveTaskCanonical(task)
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

      if (task.status === 'in_progress' || task.status === 'working') {
        entry.status = 'Working'
        if (!entry.activeTask) {
          const runningStep = [...steps].reverse().find((s) => s.status === 'running') ?? steps[steps.length - 1]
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
            timestamp: String(task.updated_at ?? task.created_at ?? new Date().toISOString()),
          })
        }
      } else if (task.status === 'done') {
        totalDoneTasks += 1
        if (entry.tasksCompleted < 1) {
          // Garantir une cohérence même si les tâches ont été terminées avant l'ajout de XP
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
        if (recentFeed.length < 12) {
          recentFeed.push({
            id: `done-${task.id}`,
            type: deliverables.length > 0 ? 'deliverable' : 'task_done',
            agentName: displayName,
            title: String(task.title ?? 'Livrable terminé'),
            detail:
              deliverables.length > 0
                ? `${deliverables.length} livrable(s) généré(s) (${deliverables.map((d) => d.format?.toUpperCase()).filter(Boolean).join(', ')})`
                : 'Livrable validé et enregistré',
            projectId: effectiveProjectId,
            timestamp: String(task.updated_at ?? task.created_at ?? new Date().toISOString()),
          })
        }
      }
    }

    for (const br of boardroomRows ?? []) {
      if (recentFeed.length < 14) {
        recentFeed.push({
          id: `br-${br.id}`,
          type: 'boardroom',
          agentName: 'COMEX',
          title: String(br.objective ?? 'Réunion stratégique').slice(0, 70),
          detail: br.project_id ? 'Déployé en projet actif' : br.status === 'completed' ? 'PV & Plan prêts' : 'Réunion en cours',
          projectId: br.project_id ? String(br.project_id) : null,
          timestamp: String(br.created_at ?? new Date().toISOString()),
        })
      }
    }

    recentFeed.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())

    const workingCount = Object.values(telemetryByCanonical).filter((a) => a.status === 'Working').length
    const activeProjectsCount = (projectRows ?? []).filter((p) => (p.progress ?? 0) < 100).length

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
        recentFeed: recentFeed.slice(0, 10),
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
