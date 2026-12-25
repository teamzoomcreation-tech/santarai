import { NextResponse } from 'next/server'
import { requireAuthenticatedUser, verifyMissionOwnership } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

type BulkBody = {
  tasks: Array<{ title: string; type?: string; status?: string }>
  agentId?: string
}

function toDbStatus(s: string | undefined): string {
  if (s === 'in_progress' || s === 'inprogress' || s === 'working') return 'in_progress'
  if (s === 'done') return 'done'
  return 'pending'
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ missionId: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  const { missionId } = await params
  if (!missionId?.trim()) {
    return NextResponse.json({ error: 'missionId required' }, { status: 400 })
  }

  let body: BulkBody
  try {
    body = (await req.json()) as BulkBody
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const tasks = Array.isArray(body.tasks) ? body.tasks : []
  if (tasks.length === 0) {
    return NextResponse.json({ error: 'tasks array required and non-empty' }, { status: 400 })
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

  const agentId = (body.agentId ?? 'ZEN').toString().trim()
  const rows = tasks.map((t) => ({
    user_id: user.id,
    project_id: (ownership.mission?.project_id as string | null) ?? null,
    mission_id: missionId.trim(),
    agent_id: agentId,
    title: String(t.title ?? '').trim() || 'Tâche',
    output_url: null,
    status: toDbStatus(t.status),
  }))

  const { error } = await admin.from('tasks').insert(rows)
  if (error) {
    console.error('Bulk tasks insert error:', error)
    return NextResponse.json(
      { error: "Impossible d'ajouter les tâches au Kanban." },
      { status: 500 }
    )
  }

  return NextResponse.json({ ok: true, count: rows.length })
}
