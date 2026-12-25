import { NextResponse } from 'next/server'
import { executeRoutineById, type RoutineRow } from '@/lib/ai/routines'
import { requireAuthenticatedUser } from '@/lib/supabase/api-auth'
import { supabaseAdmin } from '@/lib/supabase/supabase-admin'

export const maxDuration = 120

/**
 * POST /api/routines/[id]/run — Exécute immédiatement une routine planifiée à la demande.
 */
export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthenticatedUser()
  if (auth.error) return auth.error
  const { user } = auth
  const { id } = await context.params

  let admin: ReturnType<typeof supabaseAdmin>
  try {
    admin = supabaseAdmin()
  } catch {
    return NextResponse.json({ error: 'Configuration serveur manquante' }, { status: 500 })
  }

  const { data: routine, error } = await admin
    .from('agent_routines')
    .select('*')
    .eq('id', id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (error || !routine) {
    return NextResponse.json({ error: 'Routine introuvable ou accès refusé' }, { status: 404 })
  }

  const result = await executeRoutineById(admin, routine as RoutineRow)
  return NextResponse.json(result, { status: result.ok ? 200 : 500 })
}
