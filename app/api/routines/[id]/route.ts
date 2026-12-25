import { NextResponse } from 'next/server'
import { computeNextRunAt, type RoutineCadence } from '@/lib/ai/routines'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

const VALID_CADENCES: RoutineCadence[] = ['every_6h', 'daily', 'weekly', 'monthly']

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth
  const { id } = await context.params

  const { data: existing, error: fetchErr } = await supabase
    .from('agent_routines')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (fetchErr || !existing) {
    return NextResponse.json({ error: 'Routine introuvable' }, { status: 404 })
  }

  const body = await req.json().catch(() => ({}))
  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() }

  let shouldRecomputeNext = false
  let cadence = existing.cadence as RoutineCadence
  let runHourUtc = Number(existing.run_hour_utc ?? 8)
  let runDayOfWeek = existing.run_day_of_week != null ? Number(existing.run_day_of_week) : null

  if (typeof body.is_active === 'boolean') {
    updateData.is_active = body.is_active
    if (body.is_active) shouldRecomputeNext = true
  }
  if (typeof body.title === 'string' && body.title.trim().length >= 3) {
    updateData.title = body.title.trim().slice(0, 140)
  }
  if (typeof body.instruction === 'string' && body.instruction.trim().length >= 10) {
    updateData.instruction = body.instruction.trim()
  }
  if (typeof body.require_approval === 'boolean') {
    updateData.require_approval = body.require_approval
  }
  if (body.connector_id !== undefined) {
    updateData.connector_id = body.connector_id ? String(body.connector_id).trim() : null
  }
  if (typeof body.cadence === 'string' && VALID_CADENCES.includes(body.cadence as RoutineCadence)) {
    cadence = body.cadence as RoutineCadence
    updateData.cadence = cadence
    shouldRecomputeNext = true
  }
  if (body.run_hour_utc !== undefined) {
    runHourUtc = Math.max(0, Math.min(23, Number(body.run_hour_utc) || 0))
    updateData.run_hour_utc = runHourUtc
    shouldRecomputeNext = true
  }
  if (body.run_day_of_week !== undefined) {
    runDayOfWeek =
      cadence === 'weekly' ? Math.max(0, Math.min(6, Number(body.run_day_of_week) || 0)) : null
    updateData.run_day_of_week = runDayOfWeek
    shouldRecomputeNext = true
  }

  if (shouldRecomputeNext) {
    updateData.next_run_at = computeNextRunAt(cadence, runHourUtc, runDayOfWeek)
  }

  const { data: updated, error: updErr } = await supabase
    .from('agent_routines')
    .update(updateData)
    .eq('id', id)
    .eq('user_id', user.id)
    .select('*')
    .single()

  if (updErr || !updated) {
    return NextResponse.json({ error: updErr?.message ?? 'Échec mise à jour' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, routine: updated })
}

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth
  const { id } = await context.params

  const { error } = await supabase
    .from('agent_routines')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
