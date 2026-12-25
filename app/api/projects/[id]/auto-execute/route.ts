/**
 * Auto-Exécution des Tâches — Boucle Agentique Chaînée (Productivité Réelle)
 * POST /api/projects/[id]/auto-execute
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from 'next/server'
import {
  awardAgentXp,
  runAutonomousAgent,
  type PreviousTaskOutput,
  type TaskDeliverable,
} from '@/lib/ai/agent-engine'
import { requireAuthenticatedUser, verifyProjectOwnership } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 120

async function executeOneTask(
  supabase: ReturnType<typeof supabaseAdmin>,
  userId: string,
  task: any,
  previousOutputs: PreviousTaskOutput[],
  modelId: 'gpt-4o' | 'gpt-4o-mini'
): Promise<{
  id: string
  success: boolean
  output?: PreviousTaskOutput
  deliverablesCount: number
  error?: string
}> {
  const taskId = String(task.id)
  try {
    await supabase
      .from('tasks')
      .update({
        status: 'in_progress',
        execution_steps: [],
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId)

    const instruction =
      (task.description as string) ||
      (task.title as string) ||
      'Complète cette tâche selon les directives du projet.'
    const agentRole = (task.agent_role as string) || (task.agent_name as string) || 'Expert SantarAI'
    const agentIdentifier = (task.agent_name as string) || (task.agent_id as string) || null

    const result = await runAutonomousAgent({
      admin: supabase,
      userId,
      instruction,
      taskTitle: String(task.title ?? ''),
      taskId,
      agentIdentifier,
      agentRole,
      previousOutputs,
      maxSteps: 4,
      modelId,
    })

    const updatePayload: Record<string, unknown> = {
      output_content: result.outputContent,
      output_type: result.outputType,
      deliverables: result.deliverables,
      execution_steps: result.executionSteps,
      status: 'done',
      updated_at: new Date().toISOString(),
    }
    if (result.imageUrl) {
      updatePayload.image_url = result.imageUrl
    }

    const { error } = await supabase
      .from('tasks')
      .update(updatePayload)
      .eq('id', taskId)

    if (error) {
      await supabase
        .from('tasks')
        .update({ status: 'pending', updated_at: new Date().toISOString() })
        .eq('id', taskId)
      return { id: taskId, success: false, deliverablesCount: 0, error: error.message }
    }

    await awardAgentXp(supabase, userId, agentIdentifier, 25)

    return {
      id: taskId,
      success: true,
      deliverablesCount: result.deliverables.length,
      output: {
        title: String(task.title ?? 'Tâche'),
        agentName: (task.agent_name as string) ?? agentIdentifier,
        content: result.outputContent,
        deliverables: result.deliverables,
      },
    }
  } catch (err) {
    try {
      await supabase
        .from('tasks')
        .update({ status: 'pending', updated_at: new Date().toISOString() })
        .eq('id', taskId)
    } catch {
      // Non bloquant
    }
    return {
      id: taskId,
      success: false,
      deliverablesCount: 0,
      error: err instanceof Error ? err.message : 'Erreur inconnue',
    }
  }
}

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  const { id: projectId } = await context.params

  if (!process.env.OPENAI_API_KEY) {
    return NextResponse.json({ error: 'Configuration OpenAI manquante' }, { status: 500 })
  }

  let supabase: ReturnType<typeof supabaseAdmin>
  try {
    supabase = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration serveur manquante' }, { status: 500 })
  }

  const ownsProject = await verifyProjectOwnership(supabase, projectId, user.id)
  if (!ownsProject) {
    return NextResponse.json({ error: 'Projet introuvable ou accès refusé' }, { status: 403 })
  }

  // 1. Récupérer les missions du projet dans leur ordre stratégique
  const { data: missions, error: missionsError } = await supabase
    .from('missions')
    .select('id, agent_id, agent_name, created_at')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })

  if (missionsError || !missions || (missions as any[]).length === 0) {
    return NextResponse.json({ message: 'Aucune mission trouvée', executed: 0 })
  }

  const missionIds: string[] = (missions as any[]).map((m) => m.id)
  const agentByMission: Record<string, string> = {}
  for (const m of missions as any[]) {
    if (m.agent_name) agentByMission[m.id] = m.agent_name
  }

  // Charger les profils agents pour résoudre les rôles/noms propres
  const { data: userAgents } = await supabase
    .from('agents')
    .select('id, name, role')
    .eq('user_id', user.id)
  const agentRowById = new Map<string, { name: string; role: string }>()
  for (const a of userAgents ?? []) {
    agentRowById.set(String(a.id), { name: String(a.name ?? ''), role: String(a.role ?? '') })
  }

  // 2. Récupérer les tâches déjà terminées (pour amorcer le chaînage inter-agents) + les tâches pending
  const { data: allProjectTasks, error: tasksError } = await supabase
    .from('tasks')
    .select('id, title, description, agent_id, status, mission_id, output_content, deliverables, created_at')
    .in('mission_id', missionIds)
    .order('created_at', { ascending: true })

  if (tasksError || !allProjectTasks || (allProjectTasks as any[]).length === 0) {
    return NextResponse.json({ message: 'Aucune tâche trouvée', executed: 0 })
  }

  const previousOutputs: PreviousTaskOutput[] = []
  const pendingRaw: any[] = []

  for (const t of allProjectTasks as any[]) {
    const resolvedAgent =
      (t.mission_id ? agentByMission[t.mission_id] : null) ??
      (t.agent_id ? agentRowById.get(String(t.agent_id))?.name : null) ??
      null
    if (t.status === 'done' && typeof t.output_content === 'string' && t.output_content.trim().length > 40) {
      previousOutputs.push({
        title: String(t.title ?? 'Tâche terminée'),
        agentName: resolvedAgent,
        content: t.output_content,
        deliverables: Array.isArray(t.deliverables) ? (t.deliverables as TaskDeliverable[]) : undefined,
      })
    } else if (t.status === 'pending') {
      pendingRaw.push({
        ...t,
        agent_name: resolvedAgent,
        agent_role: t.agent_id && agentRowById.get(String(t.agent_id))?.role
          ? `${resolvedAgent ?? ''} — ${agentRowById.get(String(t.agent_id))?.role}`.trim()
          : resolvedAgent,
      })
    }
  }

  const tasks = pendingRaw.slice(0, 8)
  if (tasks.length === 0) {
    return NextResponse.json({ message: 'Aucune tâche pending', executed: 0 })
  }

  // 3. Exécution chaînée : séquentielle si <= 4 tâches (relais maximal), sinon par vagues de 2
  const waveSize = tasks.length <= 4 ? 1 : 2
  const modelId: 'gpt-4o' | 'gpt-4o-mini' = tasks.length <= 5 ? 'gpt-4o' : 'gpt-4o-mini'
  const results: Array<{ id: string; success: boolean; deliverablesCount: number; error?: string }> = []

  for (let i = 0; i < tasks.length; i += waveSize) {
    const wave = tasks.slice(i, i + waveSize)
    const snapshotPrev = [...previousOutputs]
    const settled = await Promise.allSettled(
      wave.map((task) => executeOneTask(supabase, user.id, task, snapshotPrev, modelId))
    )
    for (const r of settled) {
      if (r.status === 'fulfilled') {
        results.push({
          id: r.value.id,
          success: r.value.success,
          deliverablesCount: r.value.deliverablesCount,
          error: r.value.error,
        })
        if (r.value.success && r.value.output) {
          previousOutputs.push(r.value.output)
        }
      } else {
        results.push({ id: 'unknown', success: false, deliverablesCount: 0, error: String(r.reason) })
      }
    }
  }

  // 4. Passer les missions en "completed" si toutes leurs tâches sont "done"
  let totalTasksCount = 0
  let doneTasksCount = 0
  for (const missionId of missionIds) {
    const { data: mTasks } = await supabase
      .from('tasks')
      .select('status')
      .eq('mission_id', missionId)

    if (Array.isArray(mTasks) && mTasks.length > 0) {
      totalTasksCount += mTasks.length
      const doneInMission = (mTasks as any[]).filter((t) => t.status === 'done').length
      doneTasksCount += doneInMission
      if (doneInMission === mTasks.length) {
        await supabase.from('missions').update({ status: 'completed' }).eq('id', missionId)
      }
    }
  }

  // 5. Mettre à jour la progression du projet
  if (totalTasksCount > 0) {
    const progress = Math.round((doneTasksCount / totalTasksCount) * 100)
    await supabase.from('projects').update({ progress, progression: progress }).eq('id', projectId)
  }

  return NextResponse.json({
    success: true,
    total: tasks.length,
    executed: results.filter((r) => r.success).length,
    failed: results.filter((r) => !r.success).length,
    deliverablesCount: results.reduce((sum, r) => sum + r.deliverablesCount, 0),
  })
}
