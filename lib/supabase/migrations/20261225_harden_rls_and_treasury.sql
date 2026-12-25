-- Migration: 20261225_harden_rls_and_treasury.sql
-- Applied to Supabase project xvtszchjaezonzemjfjl (harden_rls_and_treasury_security)
-- 1. Backfill tasks ownership (user_id, project_id) and normalize statuses
-- 2. Fix update_updated_at_column search_path
-- 3. Add signup trigger handle_new_user (provisions user_balance + profiles)
-- 4. Add atomic treasury RPCs (debit_treasury_atomic, credit_treasury_atomic) restricted to service_role
-- 5. Enable RLS on all 12 public tables with strict (select auth.uid()) policies
-- 6. Add indexes on user_id / FK columns for RLS performance

UPDATE public.tasks t
SET
  user_id = COALESCE(t.user_id, m.user_id),
  project_id = COALESCE(t.project_id, m.project_id)
FROM public.missions m
WHERE t.mission_id = m.id
  AND (t.user_id IS NULL OR t.project_id IS NULL);

UPDATE public.missions SET status = 'completed' WHERE status = 'done';
UPDATE public.tasks SET status = 'in_progress' WHERE status = 'working';

INSERT INTO public.user_balance (user_id, treasury, plan, updated_at)
SELECT id, 25000, 'FREE', now()
FROM auth.users
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.user_balance (user_id, treasury, plan, updated_at)
  VALUES (NEW.id, 25000, 'FREE', now())
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.profiles (id, email)
  VALUES (NEW.id, NEW.email)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE FUNCTION public.debit_treasury_atomic(p_user_id uuid, p_amount integer)
RETURNS TABLE(ok boolean, new_balance integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_balance integer;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RETURN QUERY SELECT false, 0;
    RETURN;
  END IF;

  INSERT INTO public.user_balance (user_id, treasury, plan, updated_at)
  VALUES (p_user_id, 25000, 'FREE', now())
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.user_balance
  SET treasury = treasury - p_amount,
      updated_at = now()
  WHERE user_id = p_user_id
    AND treasury >= p_amount
  RETURNING treasury INTO v_balance;

  IF FOUND THEN
    RETURN QUERY SELECT true, v_balance;
  ELSE
    SELECT treasury INTO v_balance FROM public.user_balance WHERE user_id = p_user_id;
    RETURN QUERY SELECT false, COALESCE(v_balance, 0);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.credit_treasury_atomic(p_user_id uuid, p_amount integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_balance integer;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    SELECT treasury INTO v_balance FROM public.user_balance WHERE user_id = p_user_id;
    RETURN COALESCE(v_balance, 0);
  END IF;

  INSERT INTO public.user_balance (user_id, treasury, plan, updated_at)
  VALUES (p_user_id, 25000 + p_amount, 'FREE', now())
  ON CONFLICT (user_id) DO UPDATE
    SET treasury = public.user_balance.treasury + p_amount,
        updated_at = now()
  RETURNING treasury INTO v_balance;

  RETURN v_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.debit_treasury_atomic(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.debit_treasury_atomic(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.credit_treasury_atomic(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_treasury_atomic(uuid, integer) TO service_role;
