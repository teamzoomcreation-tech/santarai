import { NextResponse } from 'next/server'
import Stripe from 'stripe'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { PLAN_TOKENS, type PlanTier } from '@/lib/supabase/user-balance'

/**
 * Table officielle des prix côté serveur (en centimes d'euro).
 * Ne JAMAIS faire confiance à un montant envoyé par le client.
 */
const SERVER_PLAN_PRICES_CENTS: Record<Exclude<PlanTier, 'FREE'>, number> = {
  STARTER: 1490,     // 14,90 €
  PRO: 4900,         // 49,00 €
  ENTERPRISE: 12900, // 129,00 €
}

export async function POST(req: Request) {
  try {
    // ── 1. Authentification obligatoire ─────────────────────────────────────
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { user } = auth

    if (!process.env.STRIPE_SECRET_KEY) {
      return NextResponse.json({ error: 'STRIPE_SECRET_KEY non configurée' }, { status: 500 })
    }

    // ── 2. Validation du plan (prix & tokens calculés uniquement côté serveur)
    const body = await req.json().catch(() => ({}))
    const planName = String(body.planName ?? '').toUpperCase() as Exclude<PlanTier, 'FREE'>

    if (!(planName in SERVER_PLAN_PRICES_CENTS)) {
      return NextResponse.json({ error: 'Plan invalide' }, { status: 400 })
    }

    const amount = SERVER_PLAN_PRICES_CENTS[planName]
    const tokensAmount = PLAN_TOKENS[planName]

    const origin = req.headers.get('origin') || process.env.NEXT_PUBLIC_APP_URL || ''
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

    // ── 3. Création session Stripe avec metadata utilisateur ─────────────────
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      customer_email: user.email,
      line_items: [
        {
          price_data: {
            currency: 'eur',
            product_data: {
              name: `SANTARAI — Plan ${planName}`,
              description: `Recharge immédiate de ${tokensAmount.toLocaleString()} Tokens.`,
              images: ['https://cdn-icons-png.flaticon.com/512/4712/4712035.png'],
            },
            unit_amount: amount,
          },
          quantity: 1,
        },
      ],
      mode: 'payment',
      metadata: {
        userId: user.id,
        planName,
        tokensAmount: String(tokensAmount),
      },
      success_url: `${origin}/dashboard?payment_pending=true`,
      cancel_url: `${origin}/dashboard/subscription`,
    })

    return NextResponse.json({ url: session.url })
  } catch (err: unknown) {
    console.error('Erreur Stripe checkout:', err)
    const message = err instanceof Error ? err.message : 'Erreur lors de la création de la session'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
