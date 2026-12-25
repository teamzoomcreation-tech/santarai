import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

const PRICE_IDS: Record<string, string> = {
  pro: process.env.STRIPE_PRICE_ID_PRO || '',
  enterprise: process.env.STRIPE_PRICE_ID_ENTERPRISE || '',
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { user } = auth

    const { planId } = await request.json()

    if (!planId || typeof planId !== 'string') {
      return NextResponse.json({ error: 'Missing required field: planId' }, { status: 400 })
    }

    if (!process.env.STRIPE_SECRET_KEY) {
      return NextResponse.json({ error: 'STRIPE_SECRET_KEY not configured' }, { status: 500 })
    }

    const priceId = PRICE_IDS[planId.toLowerCase()]
    if (!priceId) {
      return NextResponse.json(
        { error: `Plan non configuré pour Stripe Subscription : ${planId}` },
        { status: 400 }
      )
    }

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: '2025-12-15.clover',
      typescript: true,
    })

    const origin = request.headers.get('origin') || request.nextUrl.origin

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      customer_email: user.email,
      success_url: `${origin}/dashboard?payment_pending=true`,
      cancel_url: `${origin}/pricing`,
      metadata: {
        userId: user.id,
        planName: planId.toUpperCase(),
      },
    })

    return NextResponse.json({ url: session.url })
  } catch (error: unknown) {
    console.error('Erreur Stripe Checkout:', error)
    const message = error instanceof Error ? error.message : 'Erreur lors de la création de la session'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
