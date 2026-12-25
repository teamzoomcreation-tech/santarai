import { NextResponse } from 'next/server'
import { dispatchToConnector, type ConnectorRow } from '@/lib/ai/connectors'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

/**
 * POST /api/approvals/[id]/review
 * Permet au PDG d'approuver (et exécuter réellement via le connecteur) ou rejeter une action proposée par un salarié IA.
 * Body: { decision: 'approve' | 'reject', editedMessage?: string, connectorId?: string }
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth
  const { id } = await context.params

  const body = await req.json().catch(() => ({}))
  const decision = body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null
  if (!decision) {
    return NextResponse.json({ error: 'decision ("approve" ou "reject") requise' }, { status: 400 })
  }

  const { data: action, error: fetchErr } = await supabase
    .from('pending_actions')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (fetchErr || !action) {
    return NextResponse.json({ error: 'Action introuvable' }, { status: 404 })
  }

  if (action.status !== 'pending') {
    return NextResponse.json(
      { error: `Cette action a déjà été traitée (${action.status}).` },
      { status: 409 }
    )
  }

  const reviewedAt = new Date().toISOString()

  if (decision === 'reject') {
    const { data: updated, error: updErr } = await supabase
      .from('pending_actions')
      .update({
        status: 'rejected',
        reviewed_at: reviewedAt,
        updated_at: reviewedAt,
      })
      .eq('id', id)
      .eq('user_id', user.id)
      .select('*')
      .single()

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 })
    }
    return NextResponse.json({ ok: true, action: updated })
  }

  // decision === 'approve'
  const existingPayload = (action.payload ?? {}) as Record<string, unknown>
  const message =
    typeof body.editedMessage === 'string' && body.editedMessage.trim().length > 0
      ? body.editedMessage.trim()
      : String(existingPayload.message ?? action.summary ?? '')
  const deliverables = Array.isArray(existingPayload.deliverables)
    ? (existingPayload.deliverables as Array<{ name: string; url: string; format?: string }>)
    : []

  const updatedPayload = { ...existingPayload, message }
  const targetConnectorId =
    typeof body.connectorId === 'string' && body.connectorId.trim()
      ? body.connectorId.trim()
      : typeof action.connector_id === 'string'
        ? action.connector_id
        : null

  if (!targetConnectorId) {
    // Pas de connecteur externe associé (ex: brouillon email / post prêt à copier/publier)
    const { data: updated, error: updErr } = await supabase
      .from('pending_actions')
      .update({
        status: 'executed',
        payload: updatedPayload,
        execution_result: { mode: 'approved_ready', note: 'Action validée et prête à diffuser.' },
        reviewed_at: reviewedAt,
        updated_at: reviewedAt,
      })
      .eq('id', id)
      .eq('user_id', user.id)
      .select('*')
      .single()

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 })
    }
    return NextResponse.json({ ok: true, action: updated, dispatched: false })
  }

  const { data: connector } = await supabase
    .from('user_connectors')
    .select('*')
    .eq('id', targetConnectorId)
    .eq('user_id', user.id)
    .eq('is_active', true)
    .maybeSingle()

  if (!connector) {
    return NextResponse.json(
      { error: 'Connecteur cible introuvable ou inactif.' },
      { status: 400 }
    )
  }

  const dispatchRes = await dispatchToConnector(connector as ConnectorRow, {
    title: String(action.title ?? 'Action SantarAI'),
    agentName: String(action.agent_name ?? 'Salarié IA'),
    message,
    deliverables,
    metadata: { actionId: action.id, actionType: action.action_type },
  })

  const { data: updated, error: updErr } = await supabase
    .from('pending_actions')
    .update({
      status: dispatchRes.ok ? 'executed' : 'failed',
      connector_id: connector.id,
      payload: updatedPayload,
      execution_result: dispatchRes,
      reviewed_at: reviewedAt,
      updated_at: reviewedAt,
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .select('*')
    .single()

  if (updErr) {
    return NextResponse.json({ error: updErr.message }, { status: 500 })
  }

  return NextResponse.json(
    {
      ok: dispatchRes.ok,
      dispatched: true,
      dispatchResult: dispatchRes,
      action: updated,
    },
    { status: dispatchRes.ok ? 200 : 502 }
  )
}
