import { NextResponse } from 'next/server'
import {
  awardAgentXp,
  runAutonomousAgent,
  type PreviousTaskOutput,
  type TaskDeliverable,
} from '@/lib/ai/agent-engine'
import { requireAuthenticatedUser, verifyTaskOwnership } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 60

/**
 * Factory Mode — Moteur Agentique Multi-Étapes (« Boucle Manus »)
 * POST { taskId, instruction, agentRole }
 * Exécute la tâche avec outils réels (Web, Scraping, RAG, Images HD, Excel/CSV/HTML/Code),
 * chaînage inter-agents sur le même projet, et récompense XP en base.
 */
export async function POST(req: Request) {
  let taskIdForRollback: string | null = null
  let adminForRollback: ReturnType<typeof supabaseAdmin> | null = null

  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { user } = auth

    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json({ error: 'OPENAI_API_KEY is missing' }, { status: 500 })
    }

    const body = await req.json().catch(() => ({}))
    const { taskId, instruction, agentRole } = body
    if (!taskId || typeof instruction !== 'string') {
      return NextResponse.json(
        { error: 'taskId and instruction are required' },
        { status: 400 }
      )
    }

    let admin: ReturnType<typeof supabaseAdmin>
    try {
      admin = supabaseAdmin()
    } catch {
      return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
    }

    const ownership = await verifyTaskOwnership(admin, String(taskId), user.id)
    if (!ownership.ok || !ownership.task) {
      return NextResponse.json({ error: 'Tâche introuvable ou accès refusé' }, { status: 403 })
    }

    const task = ownership.task
    const missionId = typeof task.mission_id === 'string' ? task.mission_id : null
    const prompt =
      String(instruction ?? task.description ?? task.title ?? '').trim() ||
      String(task.title ?? '')

    // Résoudre le nom/rôle canonique de l'agent (UUID -> nom/rôle depuis public.agents ou missions.agent_name)
    let resolvedIdentifier: string | null =
      typeof task.agent_id === 'string' ? task.agent_id : null
    let resolvedRole = String(agentRole ?? '').trim()

    let projectId: string | null =
      typeof task.project_id === 'string' ? task.project_id : null

    if (missionId) {
      const { data: missionRow } = await admin
        .from('missions')
        .select('agent_name, project_id')
        .eq('id', missionId)
        .maybeSingle()
      if (missionRow?.project_id && !projectId) {
        projectId = String(missionRow.project_id)
      }
      if (missionRow?.agent_name) {
        resolvedIdentifier = String(missionRow.agent_name)
        if (!resolvedRole) resolvedRole = String(missionRow.agent_name)
      }
    }

    if (typeof task.agent_id === 'string' && task.agent_id.length > 0) {
      const { data: agentRow } = await admin
        .from('agents')
        .select('name, role')
        .eq('id', task.agent_id)
        .eq('user_id', user.id)
        .maybeSingle()
      if (agentRow) {
        if (agentRow.name) resolvedIdentifier = String(agentRow.name)
        if (agentRow.role && !resolvedRole) {
          resolvedRole = `${agentRow.name ?? ''} — ${agentRow.role}`.trim()
        }
      }
    }

    if (!resolvedRole) resolvedRole = resolvedIdentifier || 'Expert SantarAI'

    // Marquer immédiatement la tâche "in_progress" pour l'affichage temps réel dans le QG 3D
    taskIdForRollback = String(taskId)
    adminForRollback = admin
    await admin
      .from('tasks')
      .update({
        status: 'in_progress',
        execution_steps: [],
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId)

    // Chaînage inter-agents : récupérer les livrables déjà terminés sur le même projet
    const previousOutputs: PreviousTaskOutput[] = []
    if (projectId) {
      const { data: projectMissions } = await admin
        .from('missions')
        .select('id, agent_name')
        .eq('project_id', projectId)

      const missionIds = (projectMissions ?? []).map((m: { id: string }) => m.id)
      const agentNameByMission = new Map<string, string>()
      for (const m of projectMissions ?? []) {
        if (m.agent_name) agentNameByMission.set(String(m.id), String(m.agent_name))
      }

      if (missionIds.length > 0) {
        const { data: doneTasks } = await admin
          .from('tasks')
          .select('id, title, output_content, mission_id, deliverables')
          .in('mission_id', missionIds)
          .eq('status', 'done')
          .neq('id', taskId)
          .not('output_content', 'is', null)
          .order('updated_at', { ascending: true })
          .limit(5)

        for (const dt of doneTasks ?? []) {
          if (typeof dt.output_content === 'string' && dt.output_content.trim().length > 40) {
            previousOutputs.push({
              title: String(dt.title ?? 'Tâche précédente'),
              agentName: dt.mission_id ? (agentNameByMission.get(String(dt.mission_id)) ?? null) : null,
              content: dt.output_content,
              deliverables: Array.isArray(dt.deliverables) ? (dt.deliverables as TaskDeliverable[]) : undefined,
            })
          }
        }
      }
    }

    // Exécution autonome multi-étapes (Boucle Manus)
    const result = await runAutonomousAgent({
      admin,
      userId: user.id,
      instruction: prompt,
      taskTitle: String(task.title ?? ''),
      taskId: String(taskId),
      agentIdentifier: resolvedIdentifier,
      agentRole: resolvedRole,
      previousOutputs,
      maxSteps: 5,
      modelId: 'gpt-4o',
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

    const { error: updateError } = await admin
      .from('tasks')
      .update(updatePayload)
      .eq('id', taskId)

    if (updateError) {
      console.error('[execute] Supabase update error:', updateError)
      return NextResponse.json({ error: updateError.message }, { status: 500 })
    }

    taskIdForRollback = null

    // Récompenser le salarié IA en XP réelle
    await awardAgentXp(admin, user.id, resolvedIdentifier ?? (typeof task.agent_id === 'string' ? task.agent_id : null), 25)

    // Synchroniser statut mission & progression projet
    if (missionId) {
      const { count } = await admin
        .from('tasks')
        .select('*', { count: 'exact', head: true })
        .eq('mission_id', missionId)
        .neq('status', 'done')

      if (count === 0) {
        await admin.from('missions').update({ status: 'completed' }).eq('id', missionId)
      }

      if (projectId) {
        const { data: projectMissions } = await admin
          .from('missions')
          .select('id')
          .eq('project_id', projectId)
        const mIds = (projectMissions ?? []).map((m: { id: string }) => m.id)
        if (mIds.length > 0) {
          const { data: allTasks } = await admin
            .from('tasks')
            .select('status')
            .in('mission_id', mIds)
          if (allTasks && allTasks.length > 0) {
            const doneCount = allTasks.filter((t: { status: string }) => t.status === 'done').length
            const progress = Math.round((doneCount / allTasks.length) * 100)
            await admin
              .from('projects')
              .update({ progress, progression: progress })
              .eq('id', projectId)
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      output_content: result.outputContent,
      output_type: result.outputType,
      image_url: result.imageUrl ?? (typeof task.image_url === 'string' ? task.image_url : null),
      deliverables: result.deliverables,
      execution_steps: result.executionSteps,
      tools_used: result.toolsUsed,
      web_sources: result.webSources,
      status: 'done',
    })
  } catch (err) {
    if (taskIdForRollback && adminForRollback) {
      try {
        await adminForRollback
          .from('tasks')
          .update({ status: 'pending', updated_at: new Date().toISOString() })
          .eq('id', taskIdForRollback)
      } catch {
        // Non bloquant
      }
    }
    console.error('Execute task error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal Server Error' },
      { status: 500 }
    )
  }
}
