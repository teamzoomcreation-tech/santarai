import { revalidatePath } from 'next/cache'
import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function PATCH(req: Request) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { supabase } = auth

    const body = await req.json()
    const { taskId, status, imageUrl, content, title, clearOutput, agentId } = body

    if (!taskId || typeof taskId !== 'string') {
      return NextResponse.json({ error: 'taskId requis' }, { status: 400 })
    }

    const UI_TO_DB: Record<string, string> = {
      todo: 'pending',
      inprogress: 'in_progress',
      working: 'in_progress',
      done: 'done',
    }
    const dbStatus = status ? (UI_TO_DB[status] ?? status) : undefined

    const updateData: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    }
    if (dbStatus) updateData.status = dbStatus
    if (imageUrl) updateData.image_url = imageUrl
    if (content !== undefined) updateData.description = content
    if (title !== undefined) updateData.title = title
    if (agentId !== undefined) {
      updateData.agent_id = agentId === null || agentId === '' ? null : String(agentId).trim()
    }
    if (clearOutput) {
      updateData.output_content = null
      updateData.output_type = null
    }

    // 1. Mise à jour de la tâche (protégée par RLS sur l'utilisateur authentifié)
    const { data: task, error: taskError } = await supabase
      .from('tasks')
      .update(updateData)
      .eq('id', taskId)
      .select('id, mission_id, project_id, status')
      .single()

    if (taskError) {
      console.error('[tasks/update] Supabase error:', taskError.message)
      return NextResponse.json({ error: taskError.message }, { status: 403 })
    }
    if (!task) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    // Résoudre project_id même si absent sur d'anciennes tâches
    let projectId: string | null = task.project_id ?? null
    if (!projectId && task.mission_id) {
      const { data: mRow } = await supabase
        .from('missions')
        .select('project_id')
        .eq('id', task.mission_id)
        .maybeSingle()
      projectId = mRow?.project_id ?? null
    }

    let updatedMission: { id: string; status: string } | null = null
    let nextMissionActivated: { id: string; status: string } | null = null

    // 2. Automatisation (Neural Link & Relais de mission)
    if (task.mission_id) {
      if (dbStatus === 'in_progress') {
        await supabase
          .from('missions')
          .update({ status: 'in_progress' })
          .eq('id', task.mission_id)
        updatedMission = { id: task.mission_id, status: 'in_progress' }
      }

      if (dbStatus === 'done') {
        const { count } = await supabase
          .from('tasks')
          .select('*', { count: 'exact', head: true })
          .eq('mission_id', task.mission_id)
          .neq('status', 'done')

        if (count === 0) {
          await supabase
            .from('missions')
            .update({ status: 'completed' })
            .eq('id', task.mission_id)
          updatedMission = { id: task.mission_id, status: 'completed' }

          if (projectId) {
            const { data: nextMissions } = await supabase
              .from('missions')
              .select('id, title')
              .eq('project_id', projectId)
              .eq('status', 'pending')
              .order('created_at', { ascending: true })
              .limit(1)

            if (nextMissions && nextMissions.length > 0) {
              await supabase
                .from('missions')
                .update({ status: 'in_progress' })
                .eq('id', nextMissions[0].id)
              nextMissionActivated = { id: nextMissions[0].id, status: 'in_progress' }
            }
          }
        }
      }
    }

    // 3. Recalculer la progression du projet
    if (projectId) {
      const { data: projectMissions } = await supabase
        .from('missions')
        .select('id')
        .eq('project_id', projectId)
      const missionIds = (projectMissions ?? []).map((m: { id: string }) => m.id)
      if (missionIds.length > 0) {
        const { data: allTasks } = await supabase
          .from('tasks')
          .select('status')
          .in('mission_id', missionIds)
        if (allTasks && allTasks.length > 0) {
          const doneCount = allTasks.filter((t: { status: string }) => t.status === 'done').length
          const progress = Math.round((doneCount / allTasks.length) * 100)
          await supabase.from('projects').update({ progress, progression: progress }).eq('id', projectId)
        }
      }
      revalidatePath(`/dashboard/projects/${projectId}`)
    }

    return NextResponse.json({
      success: true,
      task,
      mission: updatedMission,
      nextMissionActivated,
    })
  } catch (error) {
    console.error('[tasks/update] ERROR:', error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}