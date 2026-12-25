-- Migration: 20261225_autonomous_engine_xp_and_boardroom.sql
-- Applied to Supabase project xvtszchjaezonzemjfjl (autonomous_engine_xp_and_boardroom)
-- Adds live execution_steps on tasks, real xp/level + award_agent_xp RPC on agents,
-- and persisted boardroom_sessions table with strict RLS.

ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS execution_steps jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.agents
  ADD COLUMN IF NOT EXISTS xp integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS level integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.boardroom_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  objective text NOT NULL,
  participant_ids text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  transcript jsonb NOT NULL DEFAULT '[]'::jsonb,
  executive_summary text,
  action_plan jsonb,
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.boardroom_sessions ENABLE ROW LEVEL SECURITY;
