import { NextResponse } from 'next/server'
import { requireAuthenticatedUser, verifyMissionOwnership } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

type TaskInput = { title: string; type?: string; status?: string }
type PostBody = {
  tasks: TaskInput[]
  missionId: string
  projectId?: string
  agentId?: string
}

function toDbStatus(s: string | undefined): string {
  if (s === 'in_progress' || s === 'inprogress' || s === 'working') return 'in_progress'
  if (s === 'done') return 'done'
  return 'pending'
}

export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  let body: PostBody
  try {
    body = (await req.json()) as PostBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { tasks: tasksInput, missionId, agentId } = body
  const tasks = Array.isArray(tasksInput) ? tasksInput : []
  if (tasks.length === 0 || !missionId?.trim()) {
    return NextResponse.json(
      { error: 'tasks (non-empty array) and missionId are required' },
      { status: 400 }
    )
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Supabase configuration missing' }, { status: 500 })
  }

  const ownership = await verifyMissionOwnership(admin, missionId.trim(), user.id)
  if (!ownership.ok || !ownership.mission) {
    return NextResponse.json({ error: 'Mission introuvable ou accès refusé' }, { status: 403 })
  }

  const projectId =
    (typeof ownership.mission.project_id === 'string' && ownership.mission.project_id) ||
    body.projectId ||
    null

  const agentIdStr = (agentId ?? 'ZEN').toString().trim()
  const rows = tasks.map((t) => ({
    user_id: user.id,
    project_id: projectId,
    mission_id: missionId.trim(),
    agent_id: agentIdStr,
    title: String(t.title ?? '').trim() || 'Tâche',
    output_url: null,
    status: toDbStatus(t.status),
  }))

  const { error } = await admin.from('tasks').insert(rows)
  if (error) {
    console.error('Tasks insert error:', error)
    return NextResponse.json(
      { error: "Impossible d'ajouter les tâches au Kanban." },
      { status: 500 }
    )
  }

  return NextResponse.json({ ok: true, count: rows.length }, { status: 200 })
}
