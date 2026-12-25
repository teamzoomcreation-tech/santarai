import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

/**
 * GET /api/approvals — Retourne les actions externes proposées par les salariés IA (en attente + historique).
 */
export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const [{ data: actions, error }, { data: connectors }] = await Promise.all([
    supabase
      .from('pending_actions')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('user_connectors')
      .select('id, name, provider, is_active')
      .eq('user_id', user.id),
  ])

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const connectorMap = new Map<string, { id: string; name: string; provider: string; is_active: boolean }>()
  for (const c of connectors ?? []) {
    connectorMap.set(String(c.id), c)
  }

  const enriched = (actions ?? []).map((a) => ({
    ...a,
    connector: a.connector_id ? (connectorMap.get(String(a.connector_id)) ?? null) : null,
  }))
  const pendingCount = enriched.filter((a) => a.status === 'pending').length

  return NextResponse.json({
    actions: enriched,
    pendingCount,
  })
}
