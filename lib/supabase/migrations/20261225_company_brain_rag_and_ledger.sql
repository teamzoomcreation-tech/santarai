-- Migration: 20261225_company_brain_rag_and_ledger.sql
-- Applied to Supabase project xvtszchjaezonzemjfjl (company_brain_rag_and_ledger)
-- Enables pgvector (in extensions schema), creates company_profiles, agent_directives,
-- transactions ledger, resource_chunks (vector(1536) + HNSW), and match_resource_chunks RPC.

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.company_profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  company_name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  language text NOT NULL DEFAULT 'fr',
  website text NOT NULL DEFAULT '',
  industry text NOT NULL DEFAULT '',
  size text NOT NULL DEFAULT '',
  pitch text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  linkedin text NOT NULL DEFAULT '',
  twitter text NOT NULL DEFAULT '',
  instagram text NOT NULL DEFAULT '',
  target_audience text NOT NULL DEFAULT '',
  tone text NOT NULL DEFAULT 'Professional',
  budget_alert_threshold integer NOT NULL DEFAULT 5000,
  notifications jsonb NOT NULL DEFAULT '{"emailUpdates":true,"pushNotifications":false,"dailyReports":false,"missionCompleted":true,"lowCreditsWarning":true}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.company_profiles ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.agent_directives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  directives text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, agent_id)
);

ALTER TABLE public.agent_directives ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount >= 0),
  type text NOT NULL CHECK (type IN ('CREDIT', 'DEBIT')),
  description text NOT NULL,
  reference text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.resources
  ADD COLUMN IF NOT EXISTS extracted_text text,
  ADD COLUMN IF NOT EXISTS chunk_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS indexing_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS indexing_error text,
  ADD COLUMN IF NOT EXISTS indexed_at timestamptz;

CREATE TABLE IF NOT EXISTS public.resource_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES public.resources(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL,
  content text NOT NULL,
  embedding extensions.vector(1536),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.resource_chunks ENABLE ROW LEVEL SECURITY;
