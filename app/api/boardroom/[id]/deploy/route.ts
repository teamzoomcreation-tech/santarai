import { NextResponse } from 'next/server'
import { MARKET_CATALOG } from '@/lib/catalog'
import { MARKET_AGENTS } from '@/data/marketAgents'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'
import type { BoardroomActionPlan } from '../../route'

/**
 * POST /api/boardroom/[id]/deploy
 * Transforme le Plan d'Action d'une réunion de Direction en un vrai Projet + Missions + Tâches Supabase,
 * prêt à être auto-exécuté immédiatement par les salariés IA.
 */
export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth

  const { id: sessionId } = await context.params
  if (!sessionId?.trim()) {
    return NextResponse.json({ error: 'Identifiant de réunion manquant' }, { status: 400 })
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration Supabase manquante' }, { status: 500 })
  }

  try {
    const { data: session, error: sessionErr } = await admin
      .from('boardroom_sessions')
      .select('*')
      .eq('id', sessionId.trim())
      .eq('user_id', user.id)
      .maybeSingle()

    if (sessionErr || !session) {
      return NextResponse.json({ error: 'Réunion introuvable ou accès refusé' }, { status: 404 })
    }

    if (session.project_id) {
      return NextResponse.json({
        ok: true,
        projectId: session.project_id,
        alreadyDeployed: true,
      })
    }

    const actionPlan = (session.action_plan ?? {}) as Partial<BoardroomActionPlan>
    const planMissions = Array.isArray(actionPlan.missions) ? actionPlan.missions : []
    if (planMissions.length === 0) {
      return NextResponse.json(
        { error: "Cette réunion ne contient aucun plan d'action déployable." },
        { status: 400 }
      )
    }

    // Charger les agents en base pour mapper agent_id (UUID) proprement
    const { data: dbAgents } = await admin
      .from('agents')
      .select('id, name, role')
      .eq('user_id', user.id)

    const agentsByName = new Map<string, { id: string; name: string }>()
    for (const a of dbAgents ?? []) {
      if (a.name) agentsByName.set(String(a.name).toUpperCase(), { id: String(a.id), name: String(a.name) })
    }

    const allCatalog = [...MARKET_CATALOG, ...(MARKET_AGENTS || [])]

    const ensureAgentRow = async (agentName: string, agentSlug?: string): Promise<string | null> => {
      const upper = agentName.trim().toUpperCase()
      const existing = agentsByName.get(upper)
      if (existing) return existing.id

      const cat = allCatalog.find(
        (c) =>
          c.name.toUpperCase() === upper ||
          (agentSlug && c.id.toLowerCase() === agentSlug.toLowerCase())
      )
      const { data: inserted } = await admin
        .from('agents')
        .insert({
          user_id: user.id,
          name: cat?.name ?? upper,
          role: cat?.role ?? 'Salarié IA SantarAI',
          status: 'idle',
          avatar_color: 'cyan',
          efficiency: 88,
          tasks_completed: 0,
        })
        .select('id, name')
        .single()

      if (inserted?.id) {
        agentsByName.set(upper, { id: String(inserted.id), name: String(inserted.name) })
        return String(inserted.id)
      }
      return null
    }

    // 1. Créer le projet
    const projectName = String(actionPlan.name ?? `Comex : ${String(session.objective ?? '').slice(0, 50)}`).trim()
    const projectDesc = String(actionPlan.description ?? session.objective ?? '').trim()
    const dueDate =
      typeof actionPlan.dueDate === 'string' && actionPlan.dueDate
        ? actionPlan.dueDate
        : new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

    const { data: project, error: projErr } = await admin
      .from('projects')
      .insert({
        user_id: user.id,
        name: projectName,
        description: projectDesc,
        status: 'active',
        progress: 0,
        due_date: dueDate,
      })
      .select('id')
      .single()

    if (projErr || !project?.id) {
      return NextResponse.json(
        { error: projErr?.message ?? 'Échec création du projet' },
        { status: 500 }
      )
    }

    // 2. Créer les missions dans l'ordre du plan d'action
    const missionsToInsert = []
    for (const m of planMissions) {
      const agentUuid = await ensureAgentRow(String(m.agent_name ?? 'ZEN'), m.agent_id)
      missionsToInsert.push({
        user_id: user.id,
        project_id: project.id,
        agent_id: agentUuid,
        agent_name: String(m.agent_name ?? 'ZEN').trim(),
        title: String(m.title ?? 'Mission Comex').trim(),
        status: 'pending',
        cost: 0,
        result_snippet: String(m.description ?? projectDesc).trim(),
      })
    }

    const { data: insertedMissions, error: mErr } = await admin
      .from('missions')
      .insert(missionsToInsert)
      .select('id, title, agent_id, result_snippet')

    if (mErr || !insertedMissions) {
      return NextResponse.json(
        { error: mErr?.message ?? 'Échec création des missions' },
        { status: 500 }
      )
    }

    // 3. Créer les tâches correspondantes (liées user_id + project_id + mission_id)
    const tasksToInsert = insertedMissions.map((mission) => ({
      user_id: user.id,
      project_id: project.id,
      mission_id: mission.id,
      agent_id: mission.agent_id ?? null,
      title: mission.title,
      description: mission.result_snippet ?? projectDesc,
      status: 'pending',
    }))

    const { error: tErr } = await admin.from('tasks').insert(tasksToInsert)
    if (tErr) {
      console.error('[boardroom/deploy] tasks insert error:', tErr.message)
    }

    // 4. Lier la session Boardroom au projet créé
    await admin
      .from('boardroom_sessions')
      .update({ project_id: project.id, updated_at: new Date().toISOString() })
      .eq('id', session.id)

    return NextResponse.json({
      ok: true,
      projectId: project.id,
      missionsCreated: insertedMissions.length,
    })
  } catch (err) {
    console.error('[boardroom/deploy] error:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Erreur lors du déploiement' },
      { status: 500 }
    )
  }
}
