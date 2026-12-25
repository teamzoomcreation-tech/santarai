import { NextResponse } from 'next/server'
import { generateText, stepCountIs, tool } from 'ai'
import { openai as aiOpenai } from '@ai-sdk/openai'
import OpenAI from 'openai'
import { z } from 'zod'
import { MARKET_CATALOG } from '@/lib/catalog'
import { MARKET_AGENTS } from '@/data/marketAgents'
import { getEnterprisePromptBlock } from '@/lib/agentDirectives'
import { getCompanyBrainContext, resolveCanonicalAgentId } from '@/lib/ai/company-brain'
import { awardAgentXp } from '@/lib/ai/agent-engine'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 120

export interface BoardroomTurn {
  agentId: string
  agentName: string
  agentRole: string
  department: string
  message: string
  toolsUsed: string[]
  sources: string[]
  timestamp: string
}

export interface BoardroomActionMission {
  title: string
  agent_name: string
  agent_id: string
  description: string
  deliverable_type: string
  estimatedTokens: number
}

export interface BoardroomActionPlan {
  name: string
  description: string
  dueDate?: string
  keyDecisions: string[]
  risks: string[]
  missions: BoardroomActionMission[]
}

/**
 * GET /api/boardroom
 * Liste les réunions de Salle de Direction (Comex) de l'utilisateur connecté.
 */
export async function GET() {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  try {
    const admin = supabaseAdmin()
    const { data, error } = await admin
      .from('boardroom_sessions')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(15)

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ sessions: data ?? [] })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erreur serveur' },
      { status: 500 }
    )
  }
}

/**
 * POST /api/boardroom
 * Lance une VRAIE réunion collaborative multi-agents (Tour de table séquentiel + Outils Web/RAG + Synthèse PV + Plan d'action déployable).
 * Body : { objective: string, participantIds: string[] }
 */
export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) {
    return NextResponse.json({ error: 'OPENAI_API_KEY manquante' }, { status: 500 })
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const objective = typeof body.objective === 'string' ? body.objective.trim() : ''
    const rawIds: unknown[] = Array.isArray(body.participantIds) ? body.participantIds : []
    const participantIds: string[] = Array.from(
      new Set(rawIds.map((x) => String(x ?? '').trim()).filter((v): v is string => v.length > 0))
    ).slice(0, 6)

    if (objective.length < 5) {
      return NextResponse.json(
        { error: "Veuillez indiquer un ordre du jour d'au moins 5 caractères." },
        { status: 400 }
      )
    }
    if (participantIds.length < 2) {
      return NextResponse.json(
        { error: 'Sélectionnez au moins 2 salariés IA pour une réunion collaborative.' },
        { status: 400 }
      )
    }

    const allCatalog = [...MARKET_CATALOG, ...(MARKET_AGENTS || [])]
    const { data: userDbAgents } = await admin
      .from('agents')
      .select('id, name, role')
      .eq('user_id', user.id)

    const resolvedParticipants = participantIds.map((rawId) => {
      const canonical = resolveCanonicalAgentId(rawId) ?? rawId.toLowerCase()
      const cat = allCatalog.find(
        (c) =>
          c.id.toLowerCase() === canonical ||
          c.name.toLowerCase() === canonical ||
          c.id.toLowerCase() === rawId.toLowerCase()
      )
      const dbMatch = (userDbAgents ?? []).find(
        (a) =>
          String(a.id) === rawId ||
          String(a.name ?? '').toUpperCase() === (cat?.name ?? rawId).toUpperCase()
      )
      return {
        id: cat?.id ?? canonical,
        dbId: dbMatch?.id ?? null,
        name: cat?.name ?? dbMatch?.name ?? rawId.toUpperCase(),
        role: cat?.role ?? dbMatch?.role ?? 'Expert SantarAI',
        department: ('category' in (cat ?? {}) ? (cat as { category?: string }).category : undefined) ?? 'DIRECTION',
      }
    })

    // 1. Créer la session en base avec statut 'running'
    const { data: sessionRow, error: createErr } = await admin
      .from('boardroom_sessions')
      .insert({
        user_id: user.id,
        objective,
        participant_ids: resolvedParticipants.map((p) => p.id),
        status: 'running',
        transcript: [],
      })
      .select('*')
      .single()

    if (createErr || !sessionRow) {
      return NextResponse.json(
        { error: createErr?.message ?? 'Impossible de créer la session de réunion' },
        { status: 500 }
      )
    }

    const openaiSdk = new OpenAI({ apiKey: openaiKey })
    const sharedBrain = await getCompanyBrainContext(admin, user.id, objective)
    const transcript: BoardroomTurn[] = []

    // 2. Tour de table collaboratif séquentiel : chaque salarié écoute les précédents et apporte sa vraie expertise
    for (const participant of resolvedParticipants) {
      const toolsUsed = new Set<string>()
      const sources = new Set<string>()
      const agentDirective = getEnterprisePromptBlock(participant.id)
      const agentBrain = await getCompanyBrainContext(admin, user.id, objective, participant.id)

      const priorDiscussion =
        transcript.length === 0
          ? "Tu es le premier à prendre la parole dans cette réunion Comex. Pose un cadrage fort et factuel selon ton métier."
          : `INTERVENTIONS PRÉCÉDENTES DE TES COLLÈGUES :\n${transcript
              .map((t) => `[${t.agentName} — ${t.agentRole}] :\n${t.message}`)
              .join('\n\n')}\n\nRéagis explicitement à leurs points (complète, challenge ou chiffre) depuis ton domaine d'expertise.`

      const boardroomTools = {
        search_web: tool({
          description:
            'Recherche Web en direct pour vérifier un chiffre marché, un concurrent, un tarif ou une tendance actuelle pendant la réunion.',
          inputSchema: z.object({
            query: z.string().min(2).max(300),
          }),
          execute: async ({ query }) => {
            toolsUsed.add('search_web')
            try {
              const resp = await openaiSdk.responses.create({
                model: 'gpt-4o-mini',
                tools: [{ type: 'web_search_preview' }],
                input: `Recherche concise et factuelle pour un comité de direction : ${query}. Inclus les URLs sources.`,
              })
              const text = resp.output_text?.trim() || 'Aucun résultat.'
              const urls = text.match(/https?:\/\/[^\s)\]>"]+/g) ?? []
              urls.slice(0, 5).forEach((u) => sources.add(u.replace(/[.,;]+$/, '')))
              return { summary: text.slice(0, 2500), sources: urls.slice(0, 5) }
            } catch (err) {
              return { error: err instanceof Error ? err.message : 'Recherche indisponible' }
            }
          },
        }),
        search_company_memory: tool({
          description:
            "Consulte la Base de Connaissances interne de l'entreprise (RAG) pour citer des éléments internes précis.",
          inputSchema: z.object({
            query: z.string().min(2).max(250),
          }),
          execute: async ({ query }) => {
            toolsUsed.add('search_company_memory')
            const mem = await getCompanyBrainContext(admin, user.id, query, participant.id)
            return {
              matches: mem.matchedSources.map((s) => ({ title: s.title, excerpt: s.excerpt })),
            }
          },
        }),
      }

      const systemPrompt = [
        agentDirective,
        agentBrain.promptBlock || sharedBrain.promptBlock,
        `Tu es ${participant.name} (${participant.role}, pôle ${participant.department}) en réunion virtuelle de Salle de Direction (Comex) avec le PDG et tes collègues de SantarAI.
RÈGLES D'INTERVENTION :
- Parle comme un vrai directeur métier senior : précis, chiffré, concret, zéro blabla ni salutations inutiles.
- Si tu as besoin d'une donnée marché réelle et récente (concurrents, prix, tendances), appelle search_web.
- Réponds en 140 à 220 mots maximum, structuré en 3 points courts :
  1. **Diagnostic / Angle ${participant.department}** (en réagissant aux collègues déjà passés si pertinent)
  2. **Décision ou Recommandation concrète**
  3. **Livrable que je prends en charge** (ce que tu vas produire juste après la réunion : fichier Excel, visuel HD, campagne, audit, code, contrat…)`,
      ]
        .filter(Boolean)
        .join('\n\n')

      const turnResult = await generateText({
        model: aiOpenai('gpt-4o-mini'),
        system: systemPrompt,
        prompt: `ORDRE DU JOUR DU PDG :\n${objective}\n\n${priorDiscussion}`,
        tools: boardroomTools,
        stopWhen: stepCountIs(3),
        maxOutputTokens: 900,
        temperature: 0.5,
      })

      const turn: BoardroomTurn = {
        agentId: participant.id,
        agentName: participant.name,
        agentRole: participant.role,
        department: participant.department,
        message: turnResult.text?.trim() || 'Contribution enregistrée.',
        toolsUsed: [...toolsUsed],
        sources: [...sources],
        timestamp: new Date().toISOString(),
      }

      transcript.push(turn)

      // Persister progressivement le transcript en base
      await admin
        .from('boardroom_sessions')
        .update({ transcript, updated_at: new Date().toISOString() })
        .eq('id', sessionRow.id)
    }

    // 3. Tour 2 : Synthèse Exécutive (PV) + Plan d'Action directement déployable en Projet
    const synthPrompt = `Tu es le Secrétaire Général IA du Comité de Direction SantarAI.
Voici l'ordre du jour et le compte-rendu intégral des interventions des salariés IA présents à la réunion.

ORDRE DU JOUR :
${objective}

PARTICIPANTS AUTORISÉS (utilise UNIQUEMENT ces noms exacts pour assigner les missions) :
${resolvedParticipants.map((p) => `- ${p.name} (id: ${p.id}, rôle: ${p.role})`).join('\n')}

TRANSCRIPT DE LA RÉUNION :
${transcript.map((t) => `### ${t.agentName} (${t.agentRole})\n${t.message}`).join('\n\n')}

Produis un objet JSON STRICT contenant :
{
  "executiveSummary": "Synthèse exécutive en Markdown (3-5 phrases percutantes résumant la stratégie retenue et les synergies entre les salariés)",
  "keyDecisions": ["Décision concrète 1", "Décision concrète 2", "Décision concrète 3"],
  "risks": ["Risque identifié + parade 1", "Risque identifié + parade 2"],
  "actionPlan": {
    "name": "Nom court et professionnel du Projet (max 60 car.)",
    "description": "Description opérationnelle du projet issu de la réunion Comex",
    "missions": [
      {
        "title": "Titre concret de la mission / tâche livrable",
        "agent_name": "NOM EXACT d'un participant (ex: GHOST, RADAR, PIXEL)",
        "agent_id": "id slug exact du participant (ex: ghost, radar, pixel)",
        "description": "Brief opérationnel complet et détaillé pour que le salarié IA exécute la tâche de manière autonome et produise un livrable réel (Excel, visuel HD, étude web, code, document).",
        "deliverable_type": "xlsx | html | png | md | code | csv",
        "estimatedTokens": 2500
      }
    ]
  }
}

Crée exactement 1 mission concrète par participant (soit ${resolvedParticipants.length} missions au total), dans l'ordre logique d'exécution (Recherche/Stratégie d'abord, puis Création/Production/Tech) pour le chaînage inter-agents.`

    const synthCompletion = await openaiSdk.chat.completions.create({
      model: 'gpt-4o',
      messages: [
        { role: 'system', content: 'Tu réponds uniquement avec un JSON valide sans balises markdown.' },
        { role: 'user', content: synthPrompt },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.3,
    })

    const rawSynth = synthCompletion.choices[0]?.message?.content ?? '{}'
    let parsedSynth: {
      executiveSummary?: string
      keyDecisions?: string[]
      risks?: string[]
      actionPlan?: {
        name?: string
        description?: string
        missions?: Array<Partial<BoardroomActionMission>>
      }
    } = {}
    try {
      parsedSynth = JSON.parse(rawSynth)
    } catch {
      parsedSynth = {}
    }

    const sanitizedMissions: BoardroomActionMission[] = (parsedSynth.actionPlan?.missions ?? [])
      .filter((m) => m && m.title)
      .map((m, idx) => {
        const fallbackPart = resolvedParticipants[idx % resolvedParticipants.length]
        const matched = resolvedParticipants.find(
          (p) =>
            p.name.toUpperCase() === String(m.agent_name ?? '').toUpperCase() ||
            p.id.toLowerCase() === String(m.agent_id ?? '').toLowerCase()
        ) ?? fallbackPart
        return {
          title: String(m.title ?? `Mission ${matched.name}`).trim(),
          agent_name: matched.name,
          agent_id: matched.id,
          description: String(m.description ?? objective).trim(),
          deliverable_type: String(m.deliverable_type ?? 'md'),
          estimatedTokens: Math.max(500, Number(m.estimatedTokens ?? 2000) || 2000),
        }
      })

    if (sanitizedMissions.length === 0) {
      for (const p of resolvedParticipants) {
        sanitizedMissions.push({
          title: `${p.role} — ${objective.slice(0, 60)}`,
          agent_name: p.name,
          agent_id: p.id,
          description: `Exécute ta partie suite à la réunion Comex sur : ${objective}`,
          deliverable_type: 'md',
          estimatedTokens: 2000,
        })
      }
    }

    const actionPlan: BoardroomActionPlan = {
      name: String(parsedSynth.actionPlan?.name ?? `Comex : ${objective.slice(0, 48)}`).trim(),
      description: String(parsedSynth.actionPlan?.description ?? objective).trim(),
      dueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      keyDecisions: Array.isArray(parsedSynth.keyDecisions)
        ? parsedSynth.keyDecisions.map(String).slice(0, 6)
        : [],
      risks: Array.isArray(parsedSynth.risks) ? parsedSynth.risks.map(String).slice(0, 5) : [],
      missions: sanitizedMissions,
    }

    const executiveSummary =
      String(parsedSynth.executiveSummary ?? '').trim() ||
      `Réunion stratégique finalisée avec ${resolvedParticipants.map((p) => p.name).join(', ')} autour de : ${objective}.`

    const { data: finalSession, error: finalErr } = await admin
      .from('boardroom_sessions')
      .update({
        status: 'completed',
        transcript,
        executive_summary: executiveSummary,
        action_plan: actionPlan,
        updated_at: new Date().toISOString(),
      })
      .eq('id', sessionRow.id)
      .select('*')
      .single()

    if (finalErr) {
      return NextResponse.json({ error: finalErr.message }, { status: 500 })
    }

    // Récompenser chaque participant (+10 XP de collaboration Comex)
    await Promise.allSettled(
      resolvedParticipants.map((p) => awardAgentXp(admin, user.id, p.name, 10))
    )

    return NextResponse.json({ ok: true, session: finalSession })
  } catch (err) {
    console.error('[boardroom] POST error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erreur lors de la réunion' },
      { status: 500 }
    )
  }
}
