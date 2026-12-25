# CLAUDE.md — SantarAI v4 Guide

SantarAI is an autonomous enterprise AI workforce OS (Next.js 16 App Router + React 19 + TypeScript + TailwindCSS + Shadcn/UI + Three.js R3F 3D HQ + Supabase Postgres 17 + pgvector + OpenAI + Vercel Fluid Compute).

## Architecture Overview
- **Auth & Security:** Supabase SSR (`lib/supabase/server.ts`, `middleware.ts`), strict RLS (`TO authenticated`, `(select auth.uid()) = user_id`) on every `public.*` table, and ownership helpers in `lib/supabase/api-auth.ts`.
- **Company Brain (RAG):** `lib/ai/company-brain.ts` extracts text from uploaded PDFs (`unpdf`) and notes, chunks + embeds into `public.resource_chunks` (`pgvector` HNSW cosine index), and injects company profile + CEO directives + top matches into every agent prompt.
- **Autonomous Multi-Step Engine ("Boucle Manus"):** `lib/ai/agent-engine.ts` runs AI SDK v6 (`generateText` + `stopWhen: stepCountIs(n)`) with 6 real tools:
  1. `search_web` (OpenAI Responses `web_search_preview`)
  2. `fetch_webpage` (SSRF-protected HTTPS parser)
  3. `search_company_memory` (live `pgvector` lookup)
  4. `generate_image` (OpenAI `gpt-image-1` / fallback `dall-e-3` -> Supabase Storage `mission-files`)
  5. `create_deliverable_file` (`.xlsx`, `.csv`, `.html`, `.md`, `.json`, `.sql`, code -> `mission-files`)
  6. `propose_external_action` (queues external sends/drafts in `public.pending_actions` for 1-click CEO approval)
- **3D Workroom & Comex Boardroom:**
  - `components/LiveOfficeScene.tsx` + `components/dashboard/dashboard-qg-v2.tsx` fed in real time by `GET /api/hq/live-state`.
  - `components/dashboard/BoardroomModal.tsx` backed by `/api/boardroom` (roundtable + PV + action plan) and `/api/boardroom/[id]/deploy` (1-click project deploy + auto-execute).
- **24/7 Routines, Connectors & CEO Approvals (Bloc C):**
  - `lib/ai/connectors.ts` — SSRF-safe outbound webhooks (Slack, Discord, Zapier, Make, n8n, custom) + SHA-256 timing-safe inbound triggers (`/api/webhooks/inbound/[connectorId]`).
  - `lib/ai/routines.ts` — recurring agent missions scheduled hourly via Vercel Schedules (`vercel.json` -> `app/api/routines/cron/route.ts` with `handleSchedule`).
  - `app/dashboard/automations/page.tsx` — CEO Validation Queue + 24/7 Routines.
  - `app/dashboard/integrations/page.tsx` — Real Connector Manager.

## Key Database Tables (Supabase `xvtszchjaezonzemjfjl`)
Core: `profiles`, `user_balance`, `transactions`, `agents`, `user_agents`, `projects`, `missions`, `tasks`, `messages`, `resources`, `resource_chunks`, `company_profiles`, `agent_directives`, `boardroom_sessions`.
Bloc C: `user_connectors`, `agent_routines`, `routine_runs`, `pending_actions`.
Security-definer RPCs (service_role only): `debit_treasury_atomic`, `credit_treasury_atomic`, `match_resource_chunks`, `award_agent_xp`.

## Local Build & Tooling Conventions
- **npm install:** Always use `--legacy-peer-deps --no-audit` (due to `@ai-sdk/react` React 19 peer range vs `react@19.2.0`).
- **Next.js build in headless Linux:** `NEXT_TURBOPACK_EXPERIMENTAL_USE_SYSTEM_TLS_CERTS=1 npm run build`.
- **AI SDK v6:** Tools use `inputSchema` (not `parameters`), loop stopping uses `stopWhen: stepCountIs(n)` (not `maxSteps`), output limit is `maxOutputTokens`.
- **Never** modify `tsconfig.tsbuildinfo` in commits or commit `.env.local`.
- **Supabase Security:** Every new table MUST enable RLS with explicit `(select auth.uid()) = user_id` policies.
- **UI & Design:** Preserve Cyberpunk dark theme (`#020617`, neon cyan/indigo/emerald, glassmorphism, `components/ui`), `getAgentTheme()` from `lib/agentTheme.ts`, and 5-language i18n in `lib/i18n.ts`.
- **Stripe:** Intentionally left as the final configuration phase; keep lazy `new Stripe(...)` instantiation inside route handlers.
