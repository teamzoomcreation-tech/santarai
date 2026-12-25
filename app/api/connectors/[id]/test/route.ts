import { NextResponse } from 'next/server'
import { dispatchToConnector, type ConnectorRow } from '@/lib/ai/connectors'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

/**
 * POST /api/connectors/[id]/test — Envoie une notification réelle de test vers le connecteur.
 */
export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth
  const { id } = await context.params

  const { data: connector, error } = await supabase
    .from('user_connectors')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (error || !connector) {
    return NextResponse.json({ error: 'Connecteur introuvable' }, { status: 404 })
  }

  const dispatchRes = await dispatchToConnector(connector as ConnectorRow, {
    title: 'Test de connexion SantarAI',
    agentName: 'SANTARAI SYSTEM',
    message: `Connexion réussie entre votre QG SantarAI et "${connector.name}". Vos salariés IA peuvent désormais vous soumettre des actions vers ce canal.`,
    metadata: { test: true, connectorId: connector.id },
  })

  await supabase
    .from('user_connectors')
    .update({
      last_tested_at: new Date().toISOString(),
      last_status: dispatchRes.ok ? 'ok' : `error_${dispatchRes.status}`,
      updated_at: new Date().toISOString(),
    })
    .eq('id', connector.id)
    .eq('user_id', user.id)

  return NextResponse.json(
    {
      ok: dispatchRes.ok,
      status: dispatchRes.status,
      statusText: dispatchRes.statusText,
      responseSnippet: dispatchRes.responseSnippet,
    },
    { status: dispatchRes.ok ? 200 : 502 }
  )
}
