import { NextResponse } from 'next/server'
import { computeNextRunAt, type RoutineCadence } from '@/lib/ai/routines'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

const VALID_CADENCES: RoutineCadence[] = ['every_6h', 'daily', 'weekly', 'monthly']

/**
 * GET /api/routines — Retourne les routines 24/7 de l'utilisateur avec leurs 3 dernières exécutions.
 */
export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const [{ data: routines, error }, { data: runs }] = await Promise.all([
    supabase
      .from('agent_routines')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false }),
    supabase
      .from('routine_runs')
      .select('*')
      .eq('user_id', user.id)
      .order('started_at', { ascending: false })
      .limit(100),
  ])

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const runsByRoutine = new Map<string, Array<Record<string, unknown>>>()
  for (const r of runs ?? []) {
    const rid = String(r.routine_id)
    const arr = runsByRoutine.get(rid) ?? []
    if (arr.length < 3) {
      arr.push(r)
      runsByRoutine.set(rid, arr)
    }
  }

  const enriched = (routines ?? []).map((routine) => ({
    ...routine,
    recentRuns: runsByRoutine.get(String(routine.id)) ?? [],
  }))

  return NextResponse.json({ routines: enriched })
}

/**
 * POST /api/routines — Crée une mission récurrente autonome 24/7.
 */
export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const body = await req.json().catch(() => ({}))
  const title = String(body.title ?? '').trim().slice(0, 140)
  const agentId = String(body.agentId ?? 'zen').trim() || 'zen'
  const agentName = String(body.agentName ?? agentId.toUpperCase()).trim().slice(0, 60)
  const instruction = String(body.instruction ?? '').trim()
  const cadence = String(body.cadence ?? 'weekly') as RoutineCadence
  const runHourUtc = Math.max(0, Math.min(23, Number(body.runHourUtc ?? 8) || 8))
  const runDayOfWeek =
    cadence === 'weekly'
      ? Math.max(0, Math.min(6, Number(body.runDayOfWeek ?? 1) || 1))
      : null
  const connectorId =
    typeof body.connectorId === 'string' && body.connectorId.trim()
      ? body.connectorId.trim()
      : null
  const requireApproval = body.requireApproval !== false

  if (title.length < 3) {
    return NextResponse.json({ error: 'Titre de routine requis (min 3 car.).' }, { status: 400 })
  }
  if (instruction.length < 10) {
    return NextResponse.json(
      { error: 'Consigne détaillée requise (min 10 caractères).' },
      { status: 400 }
    )
  }
  if (!VALID_CADENCES.includes(cadence)) {
    return NextResponse.json({ error: 'Cadence invalide.' }, { status: 400 })
  }

  if (connectorId) {
    const { data: conn } = await supabase
      .from('user_connectors')
      .select('id')
      .eq('id', connectorId)
      .eq('user_id', user.id)
      .maybeSingle()
    if (!conn) {
      return NextResponse.json({ error: 'Connecteur sélectionné introuvable.' }, { status: 400 })
    }
  }

  const nextRunAt = computeNextRunAt(cadence, runHourUtc, runDayOfWeek)

  const { data: inserted, error: insErr } = await supabase
    .from('agent_routines')
    .insert({
      user_id: user.id,
      title,
      agent_id: agentId,
      agent_name: agentName,
      instruction,
      cadence,
      run_hour_utc: runHourUtc,
      run_day_of_week: runDayOfWeek,
      is_active: true,
      connector_id: connectorId,
      require_approval: requireApproval,
      next_run_at: nextRunAt,
    })
    .select('*')
    .single()

  if (insErr || !inserted) {
    return NextResponse.json(
      { error: insErr?.message ?? 'Erreur création de la routine' },
      { status: 500 }
    )
  }

  return NextResponse.json({ ok: true, routine: { ...inserted, recentRuns: [] } })
}
