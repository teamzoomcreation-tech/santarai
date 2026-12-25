import { handleSchedule } from '@vercel/schedules'
import { executeRoutineById, type RoutineRow } from '@/lib/ai/routines'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 120

/**
 * Fonction privée invoquée uniquement par Vercel Schedules (schedule/v1beta).
 * Vérifie chaque heure les routines actives arrivées à échéance et les exécute séquentiellement.
 */
export const POST = handleSchedule(async (metadata) => {
  const admin = supabaseAdmin()
  const now = new Date()
  const tenMinutesAgo = new Date(now.getTime() - 10 * 60_000).toISOString()

  const { data: dueRoutines, error } = await admin
    .from('agent_routines')
    .select('*')
    .eq('is_active', true)
    .lte('next_run_at', now.toISOString())
    .order('next_run_at', { ascending: true })
    .limit(5)

  if (error) {
    console.error(`[routines/cron] ${metadata.executionId} query error:`, error.message)
    throw new Error(error.message)
  }

  const routines = (dueRoutines ?? []) as RoutineRow[]
  let executed = 0
  let skipped = 0

  for (const routine of routines) {
    // Garde d'idempotence : éviter les doubles exécutions lors d'une redélivrance
    if (routine.last_run_at && routine.last_run_at > tenMinutesAgo) {
      skipped += 1
      continue
    }
    const res = await executeRoutineById(admin, routine)
    if (res.ok) executed += 1
    else {
      console.error(`[routines/cron] routine ${routine.id} failed:`, res.error)
    }
  }

  console.log(
    `[routines/cron] ${metadata.name} (${metadata.executionId}) done: due=${routines.length}, executed=${executed}, skipped=${skipped}`
  )
})
