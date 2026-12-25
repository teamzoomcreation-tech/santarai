import { NextResponse } from 'next/server'
import {
  sanitizeConnectorForClient,
  validateSafeHttpsUrl,
  type ConnectorRow,
} from '@/lib/ai/connectors'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth
  const { id } = await context.params

  const { data: existing, error: fetchErr } = await supabase
    .from('user_connectors')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (fetchErr || !existing) {
    return NextResponse.json({ error: 'Connecteur introuvable' }, { status: 404 })
  }

  const body = await req.json().catch(() => ({}))
  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() }

  if (typeof body.name === 'string' && body.name.trim().length >= 2) {
    updateData.name = body.name.trim().slice(0, 100)
  }
  if (typeof body.is_active === 'boolean') {
    updateData.is_active = body.is_active
  }

  if (existing.provider === 'inbound_webhook' && typeof body.defaultAgentId === 'string') {
    updateData.config = {
      ...(existing.config ?? {}),
      defaultAgentId: body.defaultAgentId.trim() || 'zen',
    }
  } else if (typeof body.webhookUrl === 'string' && existing.provider !== 'inbound_webhook') {
    const urlCheck = validateSafeHttpsUrl(body.webhookUrl)
    if (!urlCheck.ok) {
      return NextResponse.json({ error: urlCheck.error }, { status: 400 })
    }
    updateData.config = {
      ...(existing.config ?? {}),
      webhookUrl: urlCheck.url,
    }
  }

  const { data: updated, error: updErr } = await supabase
    .from('user_connectors')
    .update(updateData)
    .eq('id', id)
    .eq('user_id', user.id)
    .select('*')
    .single()

  if (updErr || !updated) {
    return NextResponse.json({ error: updErr?.message ?? 'Échec mise à jour' }, { status: 500 })
  }

  return NextResponse.json({
    ok: true,
    connector: sanitizeConnectorForClient(updated as ConnectorRow),
  })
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
    .from('user_connectors')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
