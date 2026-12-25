import { NextResponse } from 'next/server'
import {
  ALL_PROVIDERS,
  generateInboundSecret,
  sanitizeConnectorForClient,
  validateSafeHttpsUrl,
  type ConnectorProvider,
  type ConnectorRow,
} from '@/lib/ai/connectors'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

/**
 * GET /api/connectors — Liste les connecteurs configurés par l'utilisateur (secretHash masqué).
 */
export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const { data, error } = await supabase
    .from('user_connectors')
    .select('*')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const connectors = ((data ?? []) as ConnectorRow[]).map(sanitizeConnectorForClient)
  return NextResponse.json({ connectors })
}

/**
 * POST /api/connectors — Crée un connecteur réel (Slack, Discord, Zapier, Make, n8n, Webhook sortant ou entrant).
 */
export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration serveur manquante' }, { status: 500 })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const provider = String(body.provider ?? '').trim() as ConnectorProvider
    const name = String(body.name ?? '').trim().slice(0, 100)

    if (!ALL_PROVIDERS.includes(provider)) {
      return NextResponse.json({ error: 'Type de connecteur invalide.' }, { status: 400 })
    }
    if (name.length < 2) {
      return NextResponse.json({ error: 'Nom de connecteur requis (min 2 car.).' }, { status: 400 })
    }

    if (provider === 'inbound_webhook') {
      const { rawSecret, secretHash, secretPreview } = generateInboundSecret()
      const defaultAgentId = String(body.defaultAgentId ?? 'zen').trim() || 'zen'

      const { data: inserted, error: insErr } = await admin
        .from('user_connectors')
        .insert({
          user_id: user.id,
          provider,
          name,
          config: { secretHash, secretPreview, defaultAgentId },
          is_active: true,
        })
        .select('*')
        .single()

      if (insErr || !inserted) {
        return NextResponse.json(
          { error: insErr?.message ?? 'Erreur création webhook entrant' },
          { status: 500 }
        )
      }

      const origin =
        process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, '') ||
        req.headers.get('origin') ||
        'https://www.santarai.com'
      const inboundUrl = `${origin}/api/webhooks/inbound/${inserted.id}`

      return NextResponse.json({
        ok: true,
        connector: sanitizeConnectorForClient(inserted as ConnectorRow),
        inboundUrl,
        rawSecret,
      })
    }

    // Connecteur sortant : URL HTTPS validée contre SSRF
    const urlCheck = validateSafeHttpsUrl(String(body.webhookUrl ?? ''))
    if (!urlCheck.ok) {
      return NextResponse.json({ error: urlCheck.error }, { status: 400 })
    }

    const { data: inserted, error: insErr } = await admin
      .from('user_connectors')
      .insert({
        user_id: user.id,
        provider,
        name,
        config: { webhookUrl: urlCheck.url },
        is_active: true,
      })
      .select('*')
      .single()

    if (insErr || !inserted) {
      return NextResponse.json(
        { error: insErr?.message ?? 'Erreur création connecteur' },
        { status: 500 }
      )
    }

    return NextResponse.json({
      ok: true,
      connector: sanitizeConnectorForClient(inserted as ConnectorRow),
    })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erreur interne' },
      { status: 500 }
    )
  }
}
