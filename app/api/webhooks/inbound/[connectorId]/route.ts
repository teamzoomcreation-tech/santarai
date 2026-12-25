import { NextResponse } from 'next/server'
import { awardAgentXp, runAutonomousAgent } from '@/lib/ai/agent-engine'
import { verifySecret } from '@/lib/ai/connectors'
import { resolveCanonicalAgentId } from '@/lib/ai/company-brain'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 60

/**
 * POST /api/webhooks/inbound/[connectorId]
 * Déclencheur externe sécurisé (Zapier, Make, CRM, formulaires) :
 * Authentifié par Bearer <rawSecret> ou header x-santarai-secret (comparaison timing-safe sur SHA-256).
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ connectorId: string }> }
) {
  const { connectorId } = await context.params
  if (!connectorId?.trim()) {
    return NextResponse.json({ error: 'Identifiant connecteur manquant' }, { status: 400 })
  }

  const authHeader = req.headers.get('authorization') ?? ''
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : ''
  const headerSecret = req.headers.get('x-santarai-secret')?.trim() ?? ''
  const providedSecret = bearerToken || headerSecret

  if (!providedSecret) {
    return NextResponse.json(
      { error: 'Clé secrète manquante (Authorization: Bearer <secret> ou x-santarai-secret)' },
      { status: 401 }
    )
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration serveur manquante' }, { status: 500 })
  }

  const { data: connector, error: connErr } = await admin
    .from('user_connectors')
    .select('*')
    .eq('id', connectorId.trim())
    .eq('provider', 'inbound_webhook')
    .eq('is_active', true)
    .maybeSingle()

  if (connErr || !connector) {
    return NextResponse.json({ error: 'Webhook entrant introuvable ou inactif' }, { status: 404 })
  }

  const config = (connector.config ?? {}) as Record<string, unknown>
  const storedHash = typeof config.secretHash === 'string' ? config.secretHash : ''
  if (!verifySecret(providedSecret, storedHash)) {
    return NextResponse.json({ error: 'Secret webhook invalide' }, { status: 401 })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const prompt = String(body.prompt ?? body.instruction ?? body.message ?? '').trim()
    if (prompt.length < 3) {
      return NextResponse.json(
        { error: 'Champ "prompt" requis (minimum 3 caractères).' },
        { status: 400 }
      )
    }

    const title = String(body.title ?? `Webhook : ${prompt.slice(0, 60)}`).trim().slice(0, 140)
    const requestedAgent = String(body.agentId ?? config.defaultAgentId ?? 'zen').trim() || 'zen'
    const canonicalAgent = resolveCanonicalAgentId(requestedAgent) ?? requestedAgent.toLowerCase()
    const agentDisplayName = canonicalAgent.toUpperCase()

    const result = await runAutonomousAgent({
      admin,
      userId: String(connector.user_id),
      instruction: prompt,
      taskTitle: title,
      agentIdentifier: canonicalAgent,
      agentRole: agentDisplayName,
      maxSteps: 4,
      modelId: 'gpt-4o-mini',
    })

    const { data: missionRow } = await admin
      .from('missions')
      .insert({
        user_id: connector.user_id,
        project_id: null,
        agent_id: null,
        agent_name: agentDisplayName,
        title: `[Webhook] ${title}`,
        status: 'completed',
        cost: 0,
        result_snippet: result.outputContent,
        is_read: false,
      })
      .select('id')
      .single()

    await awardAgentXp(admin, String(connector.user_id), agentDisplayName, 20)

    await admin
      .from('user_connectors')
      .update({
        last_tested_at: new Date().toISOString(),
        last_status: 'triggered',
        updated_at: new Date().toISOString(),
      })
      .eq('id', connector.id)

    return NextResponse.json({
      ok: true,
      missionId: missionRow?.id ?? null,
      agentName: agentDisplayName,
      outputContent: result.outputContent,
      deliverables: result.deliverables,
      imageUrl: result.imageUrl,
    })
  } catch (err) {
    console.error('[webhooks/inbound] error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erreur exécution webhook' },
      { status: 500 }
    )
  }
}
