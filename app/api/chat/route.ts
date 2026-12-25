import { openai } from '@ai-sdk/openai'
import { streamText } from 'ai'
import { getGuardrailSystemPrompt } from '@/lib/guardrails'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'

export const maxDuration = 30

export async function POST(req: Request) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error

    const body = await req.json()
    const { messages, agent } = body

    const agentId = agent?.id ?? body.agentId ?? undefined
    const guardrail = getGuardrailSystemPrompt(agentId)

    const systemPersona =
      agent?.systemPrompt ||
      agent?.prompt ||
      `Tu es un assistant expert nommé ${agent?.name || 'GHOST'}.`

    const system = guardrail ? guardrail + systemPersona : systemPersona

    const result = await streamText({
      model: openai('gpt-4o'),
      system,
      messages,
      maxOutputTokens: 4096,
    })

    return new Response(result.textStream, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Transfer-Encoding': 'chunked',
      },
    })
  } catch (error: unknown) {
    console.error('[api/chat] ERREUR API:', error)
    const message = error instanceof Error ? error.message : 'Erreur interne'
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    })
  }
}
