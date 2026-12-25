import { NextResponse } from 'next/server'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

export type AuthSuccess = {
  user: User
  supabase: SupabaseClient
  error: null
}

export type AuthFailure = {
  user: null
  supabase: null
  error: NextResponse
}

/**
 * Vérifie la session Supabase côté serveur à partir des cookies HTTP.
 * Retourne 401 si l'utilisateur n'est pas authentifié.
 */
export async function requireAuthenticatedUser(): Promise<AuthSuccess | AuthFailure> {
  try {
    const supabase = await createClient()
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()

    if (error || !user) {
      return {
        user: null,
        supabase: null,
        error: NextResponse.json(
          { error: 'Authentification requise' },
          { status: 401 }
        ),
      }
    }

    return { user, supabase, error: null }
  } catch {
    return {
      user: null,
      supabase: null,
      error: NextResponse.json(
        { error: 'Session invalide ou expirée' },
        { status: 401 }
      ),
    }
  }
}

/**
 * Vérifie qu'un projet appartient bien à l'utilisateur authentifié.
 */
export async function verifyProjectOwnership(
  admin: SupabaseClient,
  projectId: string,
  userId: string
): Promise<boolean> {
  if (!projectId?.trim() || !userId) return false
  const { data } = await admin
    .from('projects')
    .select('id')
    .eq('id', projectId.trim())
    .eq('user_id', userId)
    .maybeSingle()
  return Boolean(data?.id)
}

/**
 * Vérifie qu'une mission appartient bien à l'utilisateur authentifié
 * (directement via user_id ou via le projet parent).
 */
export async function verifyMissionOwnership(
  admin: SupabaseClient,
  missionId: string,
  userId: string
): Promise<{ ok: boolean; mission: Record<string, unknown> | null }> {
  if (!missionId?.trim() || !userId) return { ok: false, mission: null }
  const { data: mission } = await admin
    .from('missions')
    .select('*')
    .eq('id', missionId.trim())
    .maybeSingle()

  if (!mission) return { ok: false, mission: null }
  if (mission.user_id === userId) return { ok: true, mission }

  if (mission.project_id) {
    const ownsProject = await verifyProjectOwnership(admin, String(mission.project_id), userId)
    if (ownsProject) return { ok: true, mission }
  }

  return { ok: false, mission: null }
}

/**
 * Vérifie qu'une tâche appartient bien à l'utilisateur authentifié
 * (via user_id direct ou via la mission parente).
 */
export async function verifyTaskOwnership(
  admin: SupabaseClient,
  taskId: string,
  userId: string
): Promise<{ ok: boolean; task: Record<string, unknown> | null }> {
  if (!taskId?.trim() || !userId) return { ok: false, task: null }
  const { data: task } = await admin
    .from('tasks')
    .select('*')
    .eq('id', taskId.trim())
    .maybeSingle()

  if (!task) return { ok: false, task: null }
  if (task.user_id === userId) return { ok: true, task }

  if (task.mission_id) {
    const { ok } = await verifyMissionOwnership(admin, String(task.mission_id), userId)
    if (ok) return { ok: true, task }
  }

  return { ok: false, task: null }
}
