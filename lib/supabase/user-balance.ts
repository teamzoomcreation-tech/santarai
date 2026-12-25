/**
 * Gestion de la trésorerie utilisateur (table user_balance).
 * Lecture sécurisée par RLS côté client ; toute mutation (débit / crédit / plan)
 * doit passer côté serveur via service_role et les RPC atomiques Postgres.
 */

import type { SupabaseClient } from '@supabase/supabase-js'

export type PlanTier = 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE'

const DEFAULT_TREASURY = 25_000
const DEFAULT_PLAN: PlanTier = 'FREE'

export const PLAN_TOKENS: Record<PlanTier, number> = {
  FREE: 25_000,
  STARTER: 500_000,
  PRO: 2_500_000,
  ENTERPRISE: 15_000_000,
}

export async function getTreasury(supabase: SupabaseClient, userId: string): Promise<number> {
  try {
    const { data, error } = await supabase
      .from('user_balance')
      .select('treasury')
      .eq('user_id', userId)
      .maybeSingle()

    if (!error && data) {
      return Number(data.treasury ?? DEFAULT_TREASURY)
    }

    return DEFAULT_TREASURY
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[getTreasury] Exception:', msg)
    return DEFAULT_TREASURY
  }
}

/**
 * Lit le plan d'abonnement actuel depuis user_balance.
 * Retourne 'FREE' si aucune ligne n'existe.
 */
export async function getPlan(supabase: SupabaseClient, userId: string): Promise<PlanTier> {
  try {
    const { data, error } = await supabase
      .from('user_balance')
      .select('plan')
      .eq('user_id', userId)
      .maybeSingle()

    if (!error && data && data.plan) {
      return data.plan as PlanTier
    }
    return DEFAULT_PLAN
  } catch {
    return DEFAULT_PLAN
  }
}

/**
 * Crédite atomiquement la trésorerie (côté serveur / service_role uniquement).
 */
export async function creditTreasury(
  supabaseAdmin: SupabaseClient,
  userId: string,
  amount: number
): Promise<{ ok: boolean; newBalance: number; error?: string }> {
  try {
    const { data, error } = await supabaseAdmin.rpc('credit_treasury_atomic', {
      p_user_id: userId,
      p_amount: Math.max(0, Math.round(amount)),
    })

    if (error) {
      console.error('[creditTreasury] RPC error:', error.message)
      return { ok: false, newBalance: 0, error: error.message }
    }
    return { ok: true, newBalance: Number(data ?? 0) }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[creditTreasury] Exception:', msg)
    return { ok: false, newBalance: 0, error: msg }
  }
}

/**
 * Met à jour le plan d'abonnement ET crédite les tokens correspondants.
 * Utilisé UNIQUEMENT côté serveur (service_role).
 */
export async function setPlan(
  supabaseAdmin: SupabaseClient,
  userId: string,
  plan: PlanTier,
  tokensToAdd: number
): Promise<{ ok: boolean; error?: string }> {
  try {
    const creditRes = await creditTreasury(supabaseAdmin, userId, tokensToAdd)
    if (!creditRes.ok) {
      return { ok: false, error: creditRes.error }
    }

    const { error } = await supabaseAdmin
      .from('user_balance')
      .update({ plan, updated_at: new Date().toISOString() })
      .eq('user_id', userId)

    if (error) {
      if (error.message?.includes('plan') || error.code === '42703') {
        console.warn('[setPlan] Colonne plan manquante — tokens crédités sans mise à jour plan.')
        return { ok: true }
      }
      console.error('[setPlan] Erreur update plan:', error.message)
      return { ok: false, error: error.message }
    }
    return { ok: true }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur inconnue'
    console.error('[setPlan] Exception:', msg)
    return { ok: false, error: msg }
  }
}

export async function ensureAndGetTreasury(supabase: SupabaseClient, userId: string): Promise<number> {
  return getTreasury(supabase, userId)
}

/**
 * Débite atomiquement la trésorerie (côté serveur / service_role uniquement).
 * Empêche les race conditions et les soldes négatifs.
 */
export async function debitTreasury(
  supabaseAdmin: SupabaseClient,
  userId: string,
  amount: number
): Promise<{ ok: boolean; newBalance: number; error?: string }> {
  try {
    const safeAmount = Math.max(0, Math.round(amount))
    if (safeAmount === 0) {
      const current = await getTreasury(supabaseAdmin, userId)
      return { ok: true, newBalance: current }
    }

    const { data, error } = await supabaseAdmin.rpc('debit_treasury_atomic', {
      p_user_id: userId,
      p_amount: safeAmount,
    })

    if (error) {
      console.error('[debitTreasury] RPC error:', error.message)
      return { ok: false, newBalance: 0, error: error.message }
    }

    const row = Array.isArray(data) ? data[0] : data
    if (!row || !row.ok) {
      return {
        ok: false,
        newBalance: Number(row?.new_balance ?? 0),
        error: 'Fonds insuffisants',
      }
    }

    return { ok: true, newBalance: Number(row.new_balance ?? 0) }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erreur inconnue'
    console.error('[debitTreasury] Exception:', msg)
    return { ok: false, newBalance: 0, error: msg }
  }
}
