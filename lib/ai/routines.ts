import type { SupabaseClient } from '@supabase/supabase-js'
import { awardAgentXp, runAutonomousAgent } from '@/lib/ai/agent-engine'
import { dispatchToConnector, type ConnectorRow } from '@/lib/ai/connectors'

export type RoutineCadence = 'every_6h' | 'daily' | 'weekly' | 'monthly'

export interface RoutineRow {
  id: string
  user_id: string
  title: string
  agent_id: string
  agent_name: string
  instruction: string
  cadence: RoutineCadence
  run_hour_utc: number
  run_day_of_week: number | null
  is_active: boolean
  connector_id: string | null
  require_approval: boolean
  last_run_at: string | null
  next_run_at: string
  last_status: string | null
  last_output_summary: string | null
  run_count: number
  created_at: string
  updated_at: string
}

/**
 * Calcule la prochaine exécution UTC à partir de la cadence choisie.
 */
export function computeNextRunAt(
  cadence: RoutineCadence,
  runHourUtc: number,
  runDayOfWeek: number | null | undefined,
  fromDate: Date = new Date()
): string {
  const safeHour = Math.max(0, Math.min(23, Number.isFinite(runHourUtc) ? Math.floor(runHourUtc) : 8))
  const next = new Date(fromDate.getTime())

  if (cadence === 'every_6h') {
    next.setUTCMinutes(0, 0, 0)
    next.setUTCHours(next.getUTCHours() + 6)
    return next.toISOString()
  }

  if (cadence === 'daily') {
    next.setUTCHours(safeHour, 0, 0, 0)
    if (next.getTime() <= fromDate.getTime() + 60_000) {
      next.setUTCDate(next.getUTCDate() + 1)
    }
    return next.toISOString()
  }

  if (cadence === 'weekly') {
    const targetDay =
      runDayOfWeek != null && runDayOfWeek >= 0 && runDayOfWeek <= 6
        ? Math.floor(runDayOfWeek)
        : 1 // Lundi par défaut
    next.setUTCHours(safeHour, 0, 0, 0)
    const currentDay = next.getUTCDay()
    let diffDays = (targetDay - currentDay + 7) % 7
    if (diffDays === 0 && next.getTime() <= fromDate.getTime() + 60_000) {
      diffDays = 7
    }
    next.setUTCDate(next.getUTCDate() + diffDays)
    return next.toISOString()
  }

  // monthly : 1er du mois suivant à safeHour:00 UTC
  next.setUTCDate(1)
  next.setUTCHours(safeHour, 0, 0, 0)
  if (next.getTime() <= fromDate.getTime() + 60_000) {
    next.setUTCMonth(next.getUTCMonth() + 1)
  }
  return next.toISOString()
}

function mapProviderToActionType(
  provider: string
): 'send_slack' | 'send_discord' | 'send_webhook' {
  if (provider === 'slack_webhook') return 'send_slack'
  if (provider === 'discord_webhook') return 'send_discord'
  return 'send_webhook'
}

/**
 * Exécute une routine planifiée 24/7, enregistre l'historique (routine_runs + missions),
 * attribue +25 XP et route le résultat vers le connecteur (direct ou via file de validation PDG).
 */
export async function executeRoutineById(
  admin: SupabaseClient,
  routine: RoutineRow
): Promise<{
  ok: boolean
  run: Record<string, unknown> | null
  routine: Record<string, unknown> | null
  error?: string
}> {
  const nowIso = new Date().toISOString()
  const nextRunAt = computeNextRunAt(
    routine.cadence,
    routine.run_hour_utc,
    routine.run_day_of_week,
    new Date()
  )

  const { data: runRow, error: runInsertErr } = await admin
    .from('routine_runs')
    .insert({
      routine_id: routine.id,
      user_id: routine.user_id,
      status: 'running',
      started_at: nowIso,
    })
    .select('*')
    .single()

  if (runInsertErr || !runRow) {
    return {
      ok: false,
      run: null,
      routine: null,
      error: runInsertErr?.message ?? 'Impossible de créer la trace routine_runs.',
    }
  }

  try {
    const result = await runAutonomousAgent({
      admin,
      userId: routine.user_id,
      instruction: routine.instruction,
      taskTitle: `[Routine] ${routine.title}`,
      agentIdentifier: routine.agent_id,
      agentRole: routine.agent_name,
      maxSteps: 5,
      modelId: 'gpt-4o-mini',
    })

    const completedAt = new Date().toISOString()
    const summaryText = result.outputContent.replace(/[#*_`>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)

    const { data: updatedRun } = await admin
      .from('routine_runs')
      .update({
        status: 'completed',
        output_content: result.outputContent,
        deliverables: result.deliverables,
        execution_steps: result.executionSteps,
        image_url: result.imageUrl,
        completed_at: completedAt,
      })
      .eq('id', runRow.id)
      .select('*')
      .single()

    // Archiver le livrable dans public.missions pour qu'il apparaisse dans les Archives
    await admin.from('missions').insert({
      user_id: routine.user_id,
      project_id: null,
      agent_id: null,
      agent_name: routine.agent_name,
      title: `[Routine] ${routine.title}`,
      status: 'completed',
      cost: 0,
      result_snippet: result.outputContent,
      is_read: false,
    })

    // Attribuer de l'XP réelle au salarié
    await awardAgentXp(admin, routine.user_id, routine.agent_name || routine.agent_id, 25)

    // Mettre à jour la routine
    const { data: updatedRoutine } = await admin
      .from('agent_routines')
      .update({
        last_run_at: completedAt,
        next_run_at: nextRunAt,
        last_status: 'completed',
        last_output_summary: summaryText,
        run_count: (routine.run_count ?? 0) + 1,
        updated_at: completedAt,
      })
      .eq('id', routine.id)
      .select('*')
      .single()

    // Routage vers connecteur externe (validation PDG ou envoi direct)
    if (routine.connector_id) {
      const { data: connRow } = await admin
        .from('user_connectors')
        .select('*')
        .eq('id', routine.connector_id)
        .eq('user_id', routine.user_id)
        .eq('is_active', true)
        .maybeSingle()

      if (connRow) {
        const connector = connRow as ConnectorRow
        const actionType = mapProviderToActionType(connector.provider)
        const payload = {
          message: result.outputContent.slice(0, 3500),
          deliverables: result.deliverables.map((d) => ({
            name: d.name,
            url: d.url,
            format: d.format,
          })),
          webSources: result.webSources,
        }

        if (routine.require_approval) {
          await admin.from('pending_actions').insert({
            user_id: routine.user_id,
            agent_id: routine.agent_id,
            agent_name: routine.agent_name,
            action_type: actionType,
            connector_id: connector.id,
            title: `[Routine] ${routine.title}`,
            summary: summaryText,
            payload,
            status: 'pending',
            source_routine_run_id: runRow.id,
          })
        } else {
          const dispatchRes = await dispatchToConnector(connector, {
            title: `[Routine] ${routine.title}`,
            message: result.outputContent,
            agentName: routine.agent_name,
            deliverables: payload.deliverables,
            metadata: { routineId: routine.id, runId: runRow.id },
          })
          await admin.from('pending_actions').insert({
            user_id: routine.user_id,
            agent_id: routine.agent_id,
            agent_name: routine.agent_name,
            action_type: actionType,
            connector_id: connector.id,
            title: `[Routine] ${routine.title}`,
            summary: summaryText,
            payload,
            status: dispatchRes.ok ? 'executed' : 'failed',
            source_routine_run_id: runRow.id,
            execution_result: dispatchRes,
            reviewed_at: completedAt,
          })
        }
      }
    }

    return {
      ok: true,
      run: updatedRun ?? runRow,
      routine: updatedRoutine ?? null,
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Erreur inconnue'
    const failedAt = new Date().toISOString()

    await admin
      .from('routine_runs')
      .update({
        status: 'failed',
        error_message: errMsg.slice(0, 500),
        completed_at: failedAt,
      })
      .eq('id', runRow.id)

    const { data: updatedRoutine } = await admin
      .from('agent_routines')
      .update({
        last_run_at: failedAt,
        next_run_at: nextRunAt,
        last_status: 'failed',
        last_output_summary: `Erreur : ${errMsg.slice(0, 180)}`,
        updated_at: failedAt,
      })
      .eq('id', routine.id)
      .select('*')
      .single()

    return {
      ok: false,
      run: { ...runRow, status: 'failed', error_message: errMsg },
      routine: updatedRoutine ?? null,
      error: errMsg,
    }
  }
}
