-- Bloc C : Connecteurs réels, Routines 24/7 (salariés planifiés) et Centre de Validation PDG
-- RLS strict sur toutes les tables (TO authenticated, (select auth.uid()) = user_id)

-- 1. Connecteurs externes (sortants Slack/Discord/Zapier/Make/n8n/Custom + entrants sécurisés)
CREATE TABLE IF NOT EXISTS public.user_connectors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (
    provider IN (
      'slack_webhook',
      'discord_webhook',
      'zapier',
      'make',
      'n8n',
      'custom_webhook',
      'inbound_webhook'
    )
  ),
  name text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  last_tested_at timestamptz,
  last_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Routines planifiées 24/7 (missions récurrentes autonomes)
CREATE TABLE IF NOT EXISTS public.agent_routines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  agent_id text NOT NULL,
  agent_name text NOT NULL,
  instruction text NOT NULL,
  cadence text NOT NULL CHECK (cadence IN ('every_6h', 'daily', 'weekly', 'monthly')),
  run_hour_utc integer NOT NULL DEFAULT 8 CHECK (run_hour_utc BETWEEN 0 AND 23),
  run_day_of_week integer CHECK (run_day_of_week IS NULL OR run_day_of_week BETWEEN 0 AND 6),
  is_active boolean NOT NULL DEFAULT true,
  connector_id uuid REFERENCES public.user_connectors(id) ON DELETE SET NULL,
  require_approval boolean NOT NULL DEFAULT true,
  last_run_at timestamptz,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_status text,
  last_output_summary text,
  run_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Historique d'exécution des routines
CREATE TABLE IF NOT EXISTS public.routine_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routine_id uuid NOT NULL REFERENCES public.agent_routines(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
  output_content text,
  deliverables jsonb NOT NULL DEFAULT '[]'::jsonb,
  execution_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  image_url text,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- 4. File d'approbation PDG (actions externes proposées par les salariés IA)
CREATE TABLE IF NOT EXISTS public.pending_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id text,
  agent_name text NOT NULL,
  action_type text NOT NULL CHECK (
    action_type IN (
      'send_slack',
      'send_discord',
      'send_webhook',
      'send_email_draft',
      'publish_post'
    )
  ),
  connector_id uuid REFERENCES public.user_connectors(id) ON DELETE SET NULL,
  title text NOT NULL,
  summary text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'rejected', 'failed')),
  source_task_id uuid REFERENCES public.tasks(id) ON DELETE SET NULL,
  source_routine_run_id uuid REFERENCES public.routine_runs(id) ON DELETE SET NULL,
  execution_result jsonb,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- RLS obligatoire sur les 4 tables
ALTER TABLE public.user_connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_routines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.routine_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_actions ENABLE ROW LEVEL SECURITY;

-- Policies user_connectors
DROP POLICY IF EXISTS "user_connectors_select_own" ON public.user_connectors;
CREATE POLICY "user_connectors_select_own" ON public.user_connectors
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "user_connectors_insert_own" ON public.user_connectors;
CREATE POLICY "user_connectors_insert_own" ON public.user_connectors
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "user_connectors_update_own" ON public.user_connectors;
CREATE POLICY "user_connectors_update_own" ON public.user_connectors
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "user_connectors_delete_own" ON public.user_connectors;
CREATE POLICY "user_connectors_delete_own" ON public.user_connectors
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- Policies agent_routines
DROP POLICY IF EXISTS "agent_routines_select_own" ON public.agent_routines;
CREATE POLICY "agent_routines_select_own" ON public.agent_routines
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "agent_routines_insert_own" ON public.agent_routines;
CREATE POLICY "agent_routines_insert_own" ON public.agent_routines
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "agent_routines_update_own" ON public.agent_routines;
CREATE POLICY "agent_routines_update_own" ON public.agent_routines
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "agent_routines_delete_own" ON public.agent_routines;
CREATE POLICY "agent_routines_delete_own" ON public.agent_routines
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- Policies routine_runs
DROP POLICY IF EXISTS "routine_runs_select_own" ON public.routine_runs;
CREATE POLICY "routine_runs_select_own" ON public.routine_runs
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "routine_runs_insert_own" ON public.routine_runs;
CREATE POLICY "routine_runs_insert_own" ON public.routine_runs
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "routine_runs_update_own" ON public.routine_runs;
CREATE POLICY "routine_runs_update_own" ON public.routine_runs
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "routine_runs_delete_own" ON public.routine_runs;
CREATE POLICY "routine_runs_delete_own" ON public.routine_runs
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- Policies pending_actions
DROP POLICY IF EXISTS "pending_actions_select_own" ON public.pending_actions;
CREATE POLICY "pending_actions_select_own" ON public.pending_actions
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "pending_actions_insert_own" ON public.pending_actions;
CREATE POLICY "pending_actions_insert_own" ON public.pending_actions
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "pending_actions_update_own" ON public.pending_actions;
CREATE POLICY "pending_actions_update_own" ON public.pending_actions
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "pending_actions_delete_own" ON public.pending_actions;
CREATE POLICY "pending_actions_delete_own" ON public.pending_actions
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- Index de performance & FK
CREATE INDEX IF NOT EXISTS idx_user_connectors_user_created ON public.user_connectors (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_routines_user_created ON public.agent_routines (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_routines_due ON public.agent_routines (is_active, next_run_at);
CREATE INDEX IF NOT EXISTS idx_agent_routines_connector ON public.agent_routines (connector_id);
CREATE INDEX IF NOT EXISTS idx_routine_runs_user_started ON public.routine_runs (user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started ON public.routine_runs (routine_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_actions_user_created ON public.pending_actions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_actions_user_status ON public.pending_actions (user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_actions_connector ON public.pending_actions (connector_id);

-- Triggers updated_at
DROP TRIGGER IF EXISTS trg_user_connectors_updated_at ON public.user_connectors;
CREATE TRIGGER trg_user_connectors_updated_at
  BEFORE UPDATE ON public.user_connectors
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS trg_agent_routines_updated_at ON public.agent_routines;
CREATE TRIGGER trg_agent_routines_updated_at
  BEFORE UPDATE ON public.agent_routines
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS trg_pending_actions_updated_at ON public.pending_actions;
CREATE TRIGGER trg_pending_actions_updated_at
  BEFORE UPDATE ON public.pending_actions
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
