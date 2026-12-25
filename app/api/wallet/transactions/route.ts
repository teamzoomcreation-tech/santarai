import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const { data, error } = await supabase
    .from('transactions')
    .select('id, amount, type, description, reference, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .limit(200)

  if (error) {
    console.error('[api/wallet/transactions] GET error:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const transactions = (data ?? []).map((tx) => ({
    id: tx.reference || tx.id,
    date: tx.created_at,
    amount: Number(tx.amount ?? 0),
    type: tx.type as 'CREDIT' | 'DEBIT',
    description: tx.description,
  }))

  return NextResponse.json({ transactions })
}
