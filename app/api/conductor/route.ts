import { NextResponse } from 'next/server'
import OpenAI from 'openai'
import { MARKET_CATALOG } from '@/lib/catalog'
import { getCompanyBrainContext, recordTransaction } from '@/lib/ai/company-brain'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'
import { creditTreasury, debitTreasury, getTreasury } from '@/lib/supabase/user-balance'

export const maxDuration = 30

const AGENT_COST = 15_000 // TK par agent recruté (fallback si non trouvé au catalogue)

function buildConductorPrompt(
  myAgents: { id: string; name: string; role: string }[],
  resources: { title?: string; file_type?: string; file_url?: string }[],
  companyBrainBlock?: string
) {
  const agentsJson = JSON.stringify(myAgents)
  const knowledgeBaseSection = companyBrainBlock
    ? `${companyBrainBlock}\n`
    : resources.length > 0
      ? `---
BASE DE CONNAISSANCES (LIBRARY):
Voici les fichiers disponibles dans l'entreprise :
${resources.map((r) => `- [${r.file_type || 'fichier'}] ${r.title}`).join('\n')}
---
`
      : ''
  const roleMappingRule = `ASSOCIATION STRICTE OBJECTIF → REQUIRED_ROLES (À RESPECTER IMPÉRATIVEMENT) :
- "Juridique", "Legal", "Contrat", "Audit juridique", "Loi", "Conformité", "RGPD", "Droit" → required_roles: ["LEGAL"] (agent DAIMYO, Elite)
- "Marketing", "SEO", "Post", "Vente", "LinkedIn", "TikTok", "Newsletter", "Pub", "Campagne" → required_roles: ["MARKETING"] (GHOST, AKIRA, RADAR)
- "Code", "Python", "App", "Debug", "API", "Backend", "SQL", "Tech", "Dev" → required_roles: ["TECH"] (MECHA, NINJA, ORACLE)
- "Admin", "Support", "Email", "Planning", "Résumé", "Traduction", "Traducteur" → required_roles: ["ADMIN"] (ZEN, HAIKU, BABEL)
- "Data", "Excel", "KPI", "Analytique", "Chiffres" → required_roles: ["DATA"] (ABACUS, KAMI)
- "Vente", "Prospection", "Closing", "Négociation", "Dossier commercial" → required_roles: ["SALES"] (RONIN, VIPER, SUMO)
- LEGAL utilise l'agent DAIMYO (catégorie ELITE). Ne confonds JAMAIS "Audit Juridique" avec ADMIN (ZEN).
`
  const strictRule = `RÈGLE D'ASSIGNATION STRICTE (CRITIQUE — À RESPECTER IMPÉRATIVEMENT) :
- Tu ne dois utiliser QUE les agents présents dans la liste fournie myAgents. Si aucun agent ne correspond à une mission, mets assigned_agent_id: null.
- ATTENTION : Tu dois retourner EXACTEMENT l'ID technique (champ "id") de l'agent fourni dans la liste myAgents. Ne modifie pas la casse, n'utilise JAMAIS le nom d'affichage ("name") à la place de l'id. Copie l'id tel quel.
- Noms INTERDITS (hallucinations) : "Sophie", "Max", "Pixel" (si absent), "Redac", "Client Keeper", etc.
- Chaque "assigned_agent_id" doit être SOIT l'id (UUID) présent dans la liste ci-dessus, SOIT null. Jamais "GHOST", "ghost" ou un nom — uniquement l'id.
`
  return `Tu es l'Orchestrateur SantarAI (Conductor). Tu réponds UNIQUEMENT par un objet JSON valide, sans texte avant ou après.
${knowledgeBaseSection}
${roleMappingRule}

INVENTAIRE EXACT DES AGENTS DISPONIBLES (achetés par le client) :
${agentsJson}

${strictRule}

STRUCTURE OBLIGATOIRE :
{
  "name": "Nom du projet",
  "type": "Marketing",
  "required_roles": ["TECH", "MARKETING"],
  "description": "Courte description",
  "missions": [
    { "title": "Titre", "assigned_agent_id": "<UUID ou null>", "description": "Ce que l'agent doit faire (en t'appuyant sur le Cerveau d'Entreprise si pertinent)", "estimatedTokens": 1000 }
  ]
}
- Réponds UNIQUEMENT avec ce JSON, pas de markdown, pas de bloc code.
`
}

export async function POST(req: Request) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const userId = auth.user.id

  const openaiKey = process.env.OPENAI_API_KEY
  if (!openaiKey) {
    return NextResponse.json({ error: 'FATAL: OPENAI_API_KEY is missing' }, { status: 500 })
  }

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Supabase admin configuration missing' },
      { status: 500 }
    )
  }

  try {
    const body = await req.json()
    const mode = body.mode === 'execute' ? 'execute' : 'simulate'
    const prompt = body.prompt ?? body.objective
    const plan = body.plan
    const selectedAgentIds = Array.isArray(body.selectedAgentIds)
      ? body.selectedAgentIds.map((id: unknown) => String(id).trim().toLowerCase())
      : null

    if (mode === 'execute') {
      if (!plan || typeof plan !== 'object') {
        return NextResponse.json(
          { error: "Missing or invalid 'plan' in body (required for mode: execute)" },
          { status: 400 }
        )
      }
    } else if (!prompt || typeof prompt !== 'string') {
      return NextResponse.json(
        { error: "Missing or invalid 'prompt' or 'objective' in body" },
        { status: 400 }
      )
    }

    const [agentsResult, resourcesResult, userAgentsResult] = await Promise.all([
      admin.from('agents').select('id, name, role').eq('user_id', userId),
      admin.from('resources').select('title, file_type, file_url').eq('user_id', userId),
      admin.from('user_agents').select('agent_id').eq('user_id', userId),
    ])

    const agents = agentsResult.data ?? []
    const resources = resourcesResult.data ?? []
    const fromUserAgents = (userAgentsResult.data ?? [])
      .map((r) => String(r.agent_id).trim().toLowerCase())
      .filter(Boolean)
    const fromAgentsTable = agents.flatMap((a) => {
      const catalog = MARKET_CATALOG.find((c) => c.name.toUpperCase() === (a.name ?? '').toUpperCase())
      return catalog ? [catalog.id.toLowerCase()] : []
    })
    const ownedAgentIds = new Set<string>([...fromUserAgents, ...fromAgentsTable])
    const agentById = Object.fromEntries(agents.map((a) => [a.id, a]))
    const agentByNameToRow = Object.fromEntries(
      agents.map((a) => [(a.name ?? '').toUpperCase(), a])
    )

    let projectData: Record<string, unknown>
    if (mode === 'execute') {
      projectData = plan
    } else {
      const brain = await getCompanyBrainContext(admin, userId, String(prompt))
      const systemPrompt = buildConductorPrompt(agents, resources, brain.promptBlock)
      const openai = new OpenAI({ apiKey: openaiKey })
      const completion = await openai.chat.completions.create({
        model: 'gpt-4o',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.3,
      })
      let content = (completion.choices[0]?.message?.content ?? '{}')
        .replace(/```json/gi, '')
        .replace(/```/g, '')
        .trim()
      const si = content.indexOf('{')
      const ei = content.lastIndexOf('}')
      if (si >= 0 && ei > si) content = content.substring(si, ei + 1)
      projectData = JSON.parse(content)
    }

    const requiredRolesRaw = projectData.required_roles ?? (projectData.type ? [projectData.type] : [])
    const validCategories = ['MARKETING', 'TECH', 'SALES', 'DATA', 'ADMIN', 'ELITE', 'LEGAL']
    const requiredRoles = (Array.isArray(requiredRolesRaw) ? requiredRolesRaw : [String(requiredRolesRaw)])
      .map((r) => String(r).toUpperCase())
      .filter((r) => validCategories.includes(r))
    if (requiredRoles.length === 0) requiredRoles.push('MARKETING')

    let missionsToProcess = (projectData.missions ?? []) as Record<string, unknown>[]
    if (!Array.isArray(missionsToProcess)) missionsToProcess = []

    const sanitizedMissions = missionsToProcess.map((m) => {
      let rawAgentId = (m.assigned_agent_id ?? m.agentId ?? null) as string | null
      if (rawAgentId === 'null' || rawAgentId === '' || (typeof rawAgentId !== 'string' && rawAgentId != null)) {
        rawAgentId = null
      }
      let finalAgentId: string | null = rawAgentId && agents.find((a) => a.id === rawAgentId) ? rawAgentId : null
      if (!finalAgentId && rawAgentId) {
        const byName = agents.find((a) => (a.name ?? '').toUpperCase() === String(rawAgentId).trim().toUpperCase())
        if (byName) finalAgentId = byName.id
      }
      const agentName = finalAgentId
        ? (agentById[finalAgentId]?.name ?? (m.agent_name as string) ?? null)
        : (m.agent_name as string) ?? null
      const cost = Math.max(0, Number(m.estimatedTokens ?? m.cost ?? 0) || 0)
      return {
        ...m,
        title: String(m.title ?? 'Mission sans titre').trim() || 'Mission sans titre',
        description: m.description != null ? String(m.description) : null,
        result_snippet: m.result_snippet != null ? String(m.result_snippet) : null,
        assigned_agent_id: finalAgentId,
        agent_name: agentName,
        cost,
      }
    })

    const userAgentCategories = new Set(
      agents.flatMap((a) => {
        const catalog = MARKET_CATALOG.find((c) => c.name.toUpperCase() === (a.name ?? '').toUpperCase())
        if (!catalog) return []
        const cats: string[] = [catalog.category]
        if (catalog.name === 'DAIMYO') cats.push('LEGAL')
        return cats
      })
    )
    const missingRoles = requiredRoles.filter((r) => !userAgentCategories.has(r))

    const buildPlanPayload = () => {
      const teamNames = [...new Set(sanitizedMissions.map((m) => m.agent_name).filter(Boolean))] as string[]
      const totalCost = sanitizedMissions.reduce((s, m) => s + (m.cost ?? 0), 0)
      return {
        objective: typeof prompt === 'string' ? prompt : (projectData.objective as string) ?? '',
        name: String(projectData.name ?? projectData.projectName ?? projectData.title ?? 'Nouveau Projet').trim(),
        description: String(projectData.description ?? projectData.squadName ?? 'Généré par SantarAI').trim(),
        type: projectData.type,
        required_roles: projectData.required_roles,
        missions: sanitizedMissions.map((m: Record<string, unknown>) => ({
          title: m.title,
          assigned_agent_id: m.assigned_agent_id,
          agent_name: m.agent_name,
          description: m.description ?? m.result_snippet,
          result_snippet: m.description ?? m.result_snippet,
          estimatedTokens: m.cost,
          cost: m.cost,
        })),
        team: teamNames,
        totalCost,
        dueDate: projectData.dueDate ?? projectData.due_date,
      }
    }

    if (missingRoles.length > 0 && mode === 'simulate') {
      const LEGAL_AGENT_COST = 9000
      const estimatedCost = missingRoles.reduce((sum, role) => {
        if (role === 'LEGAL') return sum + LEGAL_AGENT_COST
        const cheapest = MARKET_CATALOG.filter((a) => a.category === role).sort((a, b) => a.monthlyCost - b.monthlyCost)[0]
        return sum + (cheapest?.monthlyCost ?? 5000)
      }, 0)
      return NextResponse.json({
        status: 'MISSING_RESOURCES',
        missing_roles: missingRoles,
        estimated_cost: estimatedCost,
        plan: buildPlanPayload(),
        message: `Agents requis : ${missingRoles.join(', ')}`,
      })
    }

    if (mode === 'simulate') {
      return NextResponse.json({
        status: 'SIMULATED',
        plan: buildPlanPayload(),
      })
    }

    // ——— EXECUTE : 1. INVENTAIRE
    const validCatalogIds = new Set(MARKET_CATALOG.map((c) => c.id.toLowerCase()))
    const catalogIdsFromPlan = new Set<string>()
    for (const m of sanitizedMissions) {
      const name = (m.agent_name ?? null) as string | null
      if (!name) continue
      const catalogAgent = MARKET_CATALOG.find((c) => c.name.toUpperCase() === String(name).trim().toUpperCase())
      if (catalogAgent) catalogIdsFromPlan.add(catalogAgent.id.toLowerCase())
    }

    let nouveauxAgentsARecruterSet: Set<string>
    if (selectedAgentIds?.length) {
      const idsToRecruit = selectedAgentIds
        .filter((idLower: string) => validCatalogIds.has(idLower) && !ownedAgentIds.has(idLower))
        .map((idLower: string) => MARKET_CATALOG.find((c) => c.id.toLowerCase() === idLower)?.id)
        .filter((id: string | undefined): id is string => !!id)
      nouveauxAgentsARecruterSet = new Set(idsToRecruit)
    } else {
      nouveauxAgentsARecruterSet = new Set<string>()
      for (const idLower of catalogIdsFromPlan) {
        if (!validCatalogIds.has(idLower) || ownedAgentIds.has(idLower)) continue
        const canonical = MARKET_CATALOG.find((c) => c.id.toLowerCase() === idLower)
        if (canonical) nouveauxAgentsARecruterSet.add(canonical.id)
      }
    }
    const nouveauxAgentsARecruter = [...nouveauxAgentsARecruterSet]

    // ——— 2. FACTURATION ATOMIQUE
    const totalAgentCost = nouveauxAgentsARecruter.reduce((sum, catalogId) => {
      const entry = MARKET_CATALOG.find((c) => c.id.toLowerCase() === catalogId.toLowerCase())
      return sum + (entry?.monthlyCost ?? AGENT_COST)
    }, 0)
    const missionCost = sanitizedMissions.reduce(
      (s, m) => s + Math.max(0, Number(m.cost ?? 0) || 0),
      0
    )
    const totalToDebit = totalAgentCost + missionCost

    if (totalToDebit > 0) {
      const treasury = await getTreasury(admin, userId)
      if (treasury < totalToDebit) {
        return NextResponse.json(
          { error: 'Fonds insuffisants pour le déploiement (recrutement + coût des missions).' },
          { status: 402 }
        )
      }

      const debitResult = await debitTreasury(admin, userId, totalToDebit)
      if (!debitResult.ok) {
        return NextResponse.json(
          { error: debitResult.error ?? 'Fonds insuffisants pour le déploiement.' },
          { status: 402 }
        )
      }
    }

    const refundOnFailure = async () => {
      if (totalToDebit > 0) {
        await creditTreasury(admin, userId, totalToDebit)
      }
    }

    // ——— 3. RECRUTEMENT SÉLECTIF
    const agentsMut = [...agents]
    const sanitizedMut = [...sanitizedMissions]

    for (let i = 0; i < sanitizedMut.length; i++) {
      const m = sanitizedMut[i]
      const name = (m.agent_name ?? null) as string | null
      if (!name) continue

      const catalogAgent = MARKET_CATALOG.find((c) => c.name.toUpperCase() === String(name).toUpperCase())
      if (!catalogAgent) continue

      const catalogIdLower = catalogAgent.id.toLowerCase()
      const hasInUserAgents = ownedAgentIds.has(catalogIdLower)
      const existingRow = agentByNameToRow[catalogAgent.name.toUpperCase()]
      const hasInAgents = !!existingRow || agentsMut.some((a) => (a.name ?? '').toUpperCase() === catalogAgent.name.toUpperCase())
      const isDejaPossede = hasInUserAgents || hasInAgents

      if (isDejaPossede) {
        const row = existingRow ?? agentsMut.find((a) => (a.name ?? '').toUpperCase() === catalogAgent.name.toUpperCase())
        if (row && !m.assigned_agent_id) {
          sanitizedMut[i] = { ...m, assigned_agent_id: row.id, agent_name: catalogAgent.name }
        }
        continue
      }

      if (m.assigned_agent_id) continue

      const { data: inserted } = await admin
        .from('agents')
        .insert({
          user_id: userId,
          name: catalogAgent.name,
          role: catalogAgent.role,
          status: 'idle',
          avatar_color:
            { MARKETING: 'pink', TECH: 'blue', SALES: 'green', ADMIN: 'slate', DATA: 'cyan', ELITE: 'yellow' }[
              catalogAgent.category
            ] ?? 'cyan',
          tasks_completed: 0,
          efficiency: 85,
        })
        .select('id')
        .single()

      if (inserted?.id) {
        agentsMut.push({ id: inserted.id, name: catalogAgent.name, role: catalogAgent.role })
        agentByNameToRow[catalogAgent.name.toUpperCase()] = { id: inserted.id, name: catalogAgent.name, role: catalogAgent.role }
        sanitizedMut[i] = { ...m, assigned_agent_id: inserted.id, agent_name: catalogAgent.name }
      }
    }

    const projectName =
      String(projectData.name ?? projectData.projectName ?? projectData.title ?? 'Nouveau Projet').trim() ||
      'Nouveau Projet'
    const description = String(projectData.description ?? projectData.squadName ?? 'Généré par SantarAI').trim() || null
    const defaultDueDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const dueDate = (projectData.dueDate ?? projectData.due_date ?? defaultDueDate) as string

    const { data: project, error: projectError } = await admin
      .from('projects')
      .insert({
        user_id: userId,
        name: projectName,
        description: description ?? null,
        status: 'active',
        progress: 0,
        due_date: dueDate ?? null,
      })
      .select('id')
      .single()

    if (projectError || !project?.id) {
      await refundOnFailure()
      return NextResponse.json(
        { error: `Échec création projet: ${projectError?.message ?? 'Erreur inconnue'}` },
        { status: 500 }
      )
    }

    const missionsToInsert = sanitizedMut.map((m) => ({
      user_id: userId,
      project_id: project.id,
      agent_id: m.assigned_agent_id ?? null,
      agent_name: m.agent_name ?? null,
      title: String(m.title || 'Mission sans titre').trim(),
      status: 'pending',
      cost: Number.isNaN(m.cost) ? 0 : m.cost,
      result_snippet: String(m.description ?? m.result_snippet ?? 'Pas de description').trim(),
    }))

    const { data: missionsData, error: missionsError } = await admin
      .from('missions')
      .insert(missionsToInsert)
      .select('id, title, agent_id')

    if (missionsError) {
      await refundOnFailure()
      return NextResponse.json({ error: `Insertion missions échouée: ${missionsError.message}` }, { status: 500 })
    }
    const insertedMissions = missionsData ?? []

    // Toujours renseigner user_id et project_id sur les tâches (RLS + relais mission)
    const tasksToInsert = insertedMissions.map((mission, idx) => {
      const missionData = missionsToInsert[idx]
      const agentExists = mission.agent_id ? agentsMut.find((a) => a.id === mission.agent_id) : null
      const finalAgentId = agentExists ? agentExists.id : null
      return {
        user_id: userId,
        project_id: project.id,
        mission_id: mission.id,
        agent_id: finalAgentId,
        title: mission.title || 'Tâche',
        description: missionData?.result_snippet ?? null,
        status: 'pending',
      }
    })
    if (tasksToInsert.length > 0) {
      const { error: tasksErr } = await admin.from('tasks').insert(tasksToInsert)
      if (tasksErr) {
        console.error('[conductor] Insertion tasks échouée:', tasksErr.message)
      }
    }

    if (nouveauxAgentsARecruter.length > 0) {
      const rows = nouveauxAgentsARecruter.map((agent_id) => ({
        user_id: userId,
        agent_id: String(agent_id),
      }))
      const { error: uaError } = await admin.from('user_agents').insert(rows)
      if (uaError && uaError.code === '23505') {
        for (const row of rows) {
          const { error: singleErr } = await admin.from('user_agents').insert(row)
          if (singleErr && singleErr.code !== '23505') {
            await refundOnFailure()
            return NextResponse.json(
              { error: `Insert user_agents échoué: ${singleErr.message}` },
              { status: 400 }
            )
          }
        }
      } else if (uaError) {
        await refundOnFailure()
        return NextResponse.json(
          { error: `Insert user_agents échoué: ${uaError.message}` },
          { status: 400 }
        )
      }
    }

    if (totalToDebit > 0) {
      await recordTransaction(admin, {
        userId,
        amount: totalToDebit,
        type: 'DEBIT',
        description: `Déploiement projet : ${projectName}`,
        reference: project.id,
        metadata: {
          projectId: project.id,
          recruitedAgents: nouveauxAgentsARecruter,
          agentCost: totalAgentCost,
          missionCost,
        },
      })
    }

    return NextResponse.json({
      status: 'CREATED',
      success: true,
      projectId: project.id,
      debitedAmount: totalToDebit,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Internal server error'
    console.error('[conductor] Error:', error)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
