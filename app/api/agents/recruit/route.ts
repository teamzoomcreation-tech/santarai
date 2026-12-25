import { NextResponse } from 'next/server'
import { MARKET_CATALOG, type MarketAgent, type MarketCategory } from '@/lib/catalog'
import { recordTransaction } from '@/lib/ai/company-brain'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'
import { creditTreasury, debitTreasury, getTreasury } from '@/lib/supabase/user-balance'

const CATEGORY_TO_COLOR: Record<MarketCategory, string> = {
  MARKETING: 'pink',
  TECH: 'blue',
  SALES: 'green',
  ADMIN: 'slate',
  DATA: 'cyan',
  ELITE: 'yellow',
}

/**
 * Recrutement sécurisé d'un ou plusieurs salariés IA.
 * - Authentifie l'utilisateur via cookie de session
 * - Calcule le coût UNIQUEMENT depuis MARKET_CATALOG côté serveur (jamais depuis le client)
 * - Débite atomiquement user_balance via RPC et rollback en cas d'échec
 */
export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  let body: { agentId?: string; agentIds?: string[] }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Corps JSON invalide' }, { status: 400 })
  }

  const rawIds = Array.isArray(body.agentIds)
    ? body.agentIds
    : typeof body.agentId === 'string'
      ? [body.agentId]
      : []

  const normalizedIds = [...new Set(rawIds.map((id) => String(id).trim().toLowerCase()).filter(Boolean))]
  if (normalizedIds.length === 0) {
    return NextResponse.json({ error: 'Aucun agent spécifié' }, { status: 400 })
  }

  const catalogAgents: MarketAgent[] = []
  for (const id of normalizedIds) {
    const found = MARKET_CATALOG.find((a) => a.id.toLowerCase() === id)
    if (!found) {
      return NextResponse.json({ error: `Agent inconnu dans le catalogue : ${id}` }, { status: 400 })
    }
    catalogAgents.push(found)
  }

  const admin = supabaseAdmin()

  try {
    // 1. Vérifier les agents déjà possédés pour éviter double facturation
    const { data: existingRows, error: existingErr } = await admin
      .from('user_agents')
      .select('agent_id')
      .eq('user_id', user.id)

    if (existingErr) {
      return NextResponse.json({ error: existingErr.message }, { status: 500 })
    }

    const ownedSet = new Set(
      (existingRows ?? []).map((r: { agent_id: string }) => String(r.agent_id).trim().toLowerCase())
    )
    const agentsToBuy = catalogAgents.filter((a) => !ownedSet.has(a.id.toLowerCase()))

    if (agentsToBuy.length === 0) {
      const currentBalance = await getTreasury(admin, user.id)
      return NextResponse.json({
        ok: true,
        alreadyOwned: true,
        newBalance: currentBalance,
        debitedAmount: 0,
        recruitedAgents: [],
      })
    }

    // 2. Calculer le prix officiel côté serveur
    const totalCost = agentsToBuy.reduce((sum, a) => sum + a.monthlyCost, 0)

    // 3. Débit atomique
    const debitResult = await debitTreasury(admin, user.id, totalCost)
    if (!debitResult.ok) {
      const missing = Math.max(0, totalCost - debitResult.newBalance)
      return NextResponse.json(
        {
          ok: false,
          status: 'INSUFFICIENT_FUNDS',
          missing,
          currentBalance: debitResult.newBalance,
          required: totalCost,
          error: `Solde insuffisant (${debitResult.newBalance} TK). Coût requis : ${totalCost} TK.`,
        },
        { status: 402 }
      )
    }

    // 4. Insérer dans user_agents
    const { error: uaErr } = await admin
      .from('user_agents')
      .insert(agentsToBuy.map((a) => ({ user_id: user.id, agent_id: a.id })))

    if (uaErr && uaErr.code !== '23505') {
      await creditTreasury(admin, user.id, totalCost)
      return NextResponse.json(
        { ok: false, error: uaErr.message ?? "Erreur lors de l'enregistrement de l'agent" },
        { status: 500 }
      )
    }

    // 5. Synchroniser la table agents (utilisée par le Conductor) sans créer de doublons
    const { data: existingConductorAgents } = await admin
      .from('agents')
      .select('name')
      .eq('user_id', user.id)

    const existingNames = new Set(
      (existingConductorAgents ?? []).map((r: { name: string }) => String(r.name ?? '').toUpperCase())
    )
    const missingInAgentsTable = agentsToBuy.filter((a) => !existingNames.has(a.name.toUpperCase()))

    if (missingInAgentsTable.length > 0) {
      const { error: agentsErr } = await admin.from('agents').insert(
        missingInAgentsTable.map((a) => ({
          user_id: user.id,
          name: a.name,
          role: a.role,
          status: 'idle',
          avatar_color: CATEGORY_TO_COLOR[a.category] || 'cyan',
          tasks_completed: 0,
          efficiency: 85,
        }))
      )
      if (agentsErr) {
        console.error('[api/agents/recruit] Sync table agents échouée:', agentsErr.message)
      }
    }

    const description =
      agentsToBuy.length === 1
        ? `Recrutement ${agentsToBuy[0].name}`
        : `Déploiement équipe (${agentsToBuy.map((a) => a.name).join(', ')})`

    await recordTransaction(admin, {
      userId: user.id,
      amount: totalCost,
      type: 'DEBIT',
      description,
      metadata: { agentIds: agentsToBuy.map((a) => a.id) },
    })

    return NextResponse.json({
      ok: true,
      newBalance: debitResult.newBalance,
      debitedAmount: totalCost,
      recruitedAgents: agentsToBuy.map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
        monthlyCost: a.monthlyCost,
      })),
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erreur interne lors du recrutement'
    console.error('[api/agents/recruit] Exception:', err)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
