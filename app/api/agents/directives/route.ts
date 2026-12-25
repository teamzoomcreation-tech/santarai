import { NextResponse } from 'next/server'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { resolveCanonicalAgentId } from '@/lib/ai/company-brain'

export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const { data, error } = await supabase
    .from('agent_directives')
    .select('agent_id, directives, updated_at')
    .eq('user_id', user.id)

  if (error) {
    console.error('[api/agents/directives] GET error:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const map: Record<string, string> = {}
  for (const row of data ?? []) {
    map[row.agent_id] = row.directives ?? ''
  }

  return NextResponse.json({ directives: map })
}

export async function PUT(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user, supabase } = auth

  const body = await req.json().catch(() => null)
  const rawAgentId = typeof body?.agentId === 'string' ? body.agentId : ''
  const directives = typeof body?.directives === 'string' ? body.directives.trim().slice(0, 4000) : ''

  const agentId = resolveCanonicalAgentId(rawAgentId)
  if (!agentId) {
    return NextResponse.json({ error: 'agentId requis' }, { status: 400 })
  }

  const { error } = await supabase
    .from('agent_directives')
    .upsert(
      {
        user_id: user.id,
        agent_id: agentId,
        directives,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,agent_id' }
    )

  if (error) {
    console.error('[api/agents/directives] PUT error:', error.message)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true, agentId, directives })
}
