import { openai } from '@ai-sdk/openai'
import { streamText } from 'ai'
import { getGuardrailSystemPrompt } from '@/lib/guardrails'
import { getEnterprisePromptBlock } from '@/lib/agentDirectives'
import { getCompanyBrainContext } from '@/lib/ai/company-brain'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 30

export async function POST(req: Request) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error

    const body = await req.json()
    const { messages, agent } = body

    const agentId = agent?.id ?? body.agentId ?? undefined
    const guardrail = getGuardrailSystemPrompt(agentId)
    const enterpriseBlock = agentId && agentId !== 'system' ? getEnterprisePromptBlock(agentId) : ''

    const lastUserMessage = Array.isArray(messages)
      ? [...messages].reverse().find((m) => m?.role === 'user')?.content ?? ''
      : ''

    let companyBrainBlock = ''
    try {
      const brain = await getCompanyBrainContext(
        supabaseAdmin(),
        auth.user.id,
        typeof lastUserMessage === 'string' ? lastUserMessage : '',
        agentId && agentId !== 'system' ? agentId : undefined
      )
      companyBrainBlock = brain.promptBlock
    } catch (brainErr) {
      console.error('[api/chat] Company brain load skipped:', brainErr)
    }

    const systemPersona =
      agent?.systemPrompt ||
      agent?.prompt ||
      `Tu es un assistant expert nommé ${agent?.name || 'GHOST'}.`

    const system = [guardrail, enterpriseBlock, companyBrainBlock, systemPersona]
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .join('\n\n')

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
