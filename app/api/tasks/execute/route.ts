import { NextResponse } from 'next/server'
import OpenAI from 'openai'
import { getEnterprisePromptBlock } from '@/lib/agentDirectives'
import { getCompanyBrainContext } from '@/lib/ai/company-brain'
import { requireAuthenticatedUser, verifyTaskOwnership } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 30

/**
 * Factory Mode - Génération automatique du contenu via OpenAI
 * POST { taskId, instruction, agentRole }
 * Vérifie l'authentification et la propriété de la tâche avant toute exécution IA.
 */
export async function POST(req: Request) {
  try {
    const auth = await requireAuthenticatedUser()
    if (auth.error) return auth.error
    const { user } = auth

    const openaiKey = process.env.OPENAI_API_KEY
    if (!openaiKey) {
      return NextResponse.json({ error: 'OPENAI_API_KEY is missing' }, { status: 500 })
    }

    const body = await req.json().catch(() => ({}))
    const { taskId, instruction, agentRole } = body
    if (!taskId || typeof instruction !== 'string') {
      return NextResponse.json(
        { error: 'taskId and instruction are required' },
        { status: 400 }
      )
    }

    let admin: ReturnType<typeof supabaseAdmin>
    try {
      admin = supabaseAdmin()
    } catch {
      return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
    }

    const ownership = await verifyTaskOwnership(admin, String(taskId), user.id)
    if (!ownership.ok || !ownership.task) {
      return NextResponse.json({ error: 'Tâche introuvable ou accès refusé' }, { status: 403 })
    }

    const task = ownership.task
    const prompt = String(instruction ?? task.description ?? task.title ?? '').trim() || String(task.title ?? '')
    const role = String(agentRole ?? 'Assistant polyvalent').trim()
    const agentIdentifier = typeof task.agent_id === 'string' ? task.agent_id : undefined
    const enterpriseBlock = getEnterprisePromptBlock(agentIdentifier)
    const brain = await getCompanyBrainContext(
      admin,
      user.id,
      `${String(task.title ?? '')} ${prompt}`,
      agentIdentifier
    )

    const systemPrompt = `${enterpriseBlock ? `${enterpriseBlock}\n\n` : ''}${brain.promptBlock ? `${brain.promptBlock}\n\n` : ''}Tu es un expert d'élite de l'agence virtuelle SantarAI. Tu produis des livrables B2B haut de gamme.

RÈGLES ABSOLUES :
1. AUCUN style conversationnel. Ne dis jamais bonjour, ni "Voici le travail", ni "J'ai préparé pour vous". Ne dis jamais "En tant qu'IA" ou t'excuser de manière robotique.
2. AUCUN emoji. Aucun point d'exclamation. Ponctuation neutre (point uniquement). Ton sec, direct, orienté résultat.
3. Ton livrable DOIT OBLIGATOIREMENT suivre cette structure Markdown stricte (mémo interne : Objet, Contexte, Action, Résultat) :

# [Titre professionnel du Livrable]

## Executive Summary
(1 phrase claire sur l'objectif accompli)

## Cœur du Livrable
(Le contenu principal généré : code, texte, plan, etc. — formaté proprement. Pour code : SQL, TSX, ou autre — livrable exploitable.)

## Recommandations Stratégiques
(1 ou 2 bullet points ultra-pertinents pour la suite)

4. Rôle applicatif : ${role}. Exécute la consigne en respectant scrupuleusement cette structure. Le livrable pourra être exporté en PDF (Bilan de Mission) sans retouche.
5. Ne coupe jamais ta réponse. Produis le livrable en entier jusqu'à la fin de la section Recommandations Stratégiques. Aucune limite de longueur imposée côté consigne.`

    const openai = new OpenAI({ apiKey: openaiKey })
    const completion = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      temperature: 0.7,
      max_tokens: 8192,
    })

    const outputContent =
      completion.choices[0]?.message?.content?.trim() ?? '(Aucun contenu généré)'

    const isCode =
      /^```[\s\S]*?```/m.test(outputContent) ||
      outputContent.includes('def ') ||
      outputContent.includes('function ') ||
      outputContent.includes('const ') ||
      outputContent.includes('import ') ||
      outputContent.includes('SELECT ') ||
      outputContent.includes('CREATE TABLE') ||
      outputContent.includes('INSERT INTO') ||
      /\b\.(sql|tsx|ts|jsx)\b/.test(outputContent)

    const outputType = isCode ? 'code' : 'text'

    const { error: updateError } = await admin
      .from('tasks')
      .update({
        output_content: outputContent,
        output_type: outputType,
        status: 'done',
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId)

    if (updateError) {
      console.error('[execute] Supabase update error:', updateError)
      return NextResponse.json({ error: updateError.message }, { status: 500 })
    }

    // Mettre à jour la mission parente et la progression projet si toutes les tâches sont done
    const missionId = typeof task.mission_id === 'string' ? task.mission_id : null
    if (missionId) {
      const { count } = await admin
        .from('tasks')
        .select('*', { count: 'exact', head: true })
        .eq('mission_id', missionId)
        .neq('status', 'done')

      if (count === 0) {
        await admin.from('missions').update({ status: 'completed' }).eq('id', missionId)
      }

      const projectId =
        typeof task.project_id === 'string'
          ? task.project_id
          : (await admin.from('missions').select('project_id').eq('id', missionId).maybeSingle()).data?.project_id

      if (projectId) {
        const { data: projectMissions } = await admin
          .from('missions')
          .select('id')
          .eq('project_id', projectId)
        const mIds = (projectMissions ?? []).map((m: { id: string }) => m.id)
        if (mIds.length > 0) {
          const { data: allTasks } = await admin
            .from('tasks')
            .select('status')
            .in('mission_id', mIds)
          if (allTasks && allTasks.length > 0) {
            const doneCount = allTasks.filter((t: { status: string }) => t.status === 'done').length
            const progress = Math.round((doneCount / allTasks.length) * 100)
            await admin.from('projects').update({ progress, progression: progress }).eq('id', projectId)
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      output_content: outputContent,
      output_type: outputType,
      status: 'done',
    })
  } catch (err) {
    console.error('Execute task error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal Server Error' },
      { status: 500 }
    )
  }
}
