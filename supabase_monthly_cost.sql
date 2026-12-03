-- ============================================================================
-- MONTHLY COST: each staff member enters their own Salary / Allowance,
-- Conveyance and Others (BDT) for every month. Replaces the Google Form
-- "July to November Financial Collection Form".
-- Run once in Supabase Dashboard -> SQL Editor, AFTER supabase_manpower_salary.sql.
--
-- DRAFT: NOT RUN YET. Waiting for approval of the tab.
--
-- Who may do what (checked here, in the database):
--   * Every active user: read and save ONLY their own rows. Identity comes from
--     the login session, never from a typed ID.
--   * Admin, Assistant Director and above: read everyone's rows (and who has
--     not submitted) for a financial year, for the review table and Excel export.
-- Amounts must be numbers between 0 and 10,000,000. Others needs a short note.
-- Months after the current month cannot be saved.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.staff_monthly_cost (
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  emp_id TEXT NOT NULL,                       -- copied from users at save time, for exports
  month TEXT NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),   -- 'YYYY-MM'
  salary NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (salary >= 0 AND salary <= 10000000),
  conveyance NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (conveyance >= 0 AND conveyance <= 10000000),
  others NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (others >= 0 AND others <= 10000000),
  others_note TEXT NOT NULL DEFAULT '' CHECK (length(others_note) <= 200),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, month)
);
CREATE INDEX IF NOT EXISTS staff_monthly_cost_month_idx ON public.staff_monthly_cost (month);
ALTER TABLE public.staff_monthly_cost ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_monthly_cost FROM anon, authenticated;

-- the logged-in user (NULL when the session is missing or expired)
CREATE OR REPLACE FUNCTION public._monthly_cost_caller(p_session TEXT)
RETURNS public.users
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users%ROWTYPE;
BEGIN
  SELECT u.* INTO v_user
  FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id
  WHERE s.token_hash = encode(digest(COALESCE(p_session, ''), 'sha256'), 'hex')
    AND s.expires_at > NOW() AND u.status = 'ACTIVE';
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_caller(TEXT) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- My own rows for one financial year (July p_fy_start .. June p_fy_start+1),
-- plus my Manpower salary / conveyance so the form can offer them as a start.
-- NULL when the session is missing or expired.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_monthly_cost_mine(p_session TEXT, p_fy_start INT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_from TEXT := format('%s-07', p_fy_start);
  v_to   TEXT := format('%s-06', p_fy_start + 1);
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'defaults', (
      SELECT jsonb_build_object('salary', m.salary, 'conveyance', m.conveyance)
      FROM public.manpower_salary m WHERE upper(m.emp_id) = upper(v_user.emp_id)
    ),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'month', c.month, 'salary', c.salary, 'conveyance', c.conveyance,
        'others', c.others, 'othersNote', c.others_note,
        'submittedAt', c.submitted_at, 'updatedAt', c.updated_at
      ) ORDER BY c.month)
      FROM public.staff_monthly_cost c
      WHERE c.user_id = v_user.id AND c.month BETWEEN v_from AND v_to
    ), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_mine(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_mine(TEXT, INT) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- Save my rows. p_rows = [{ month, salary, conveyance, others, othersNote }].
-- Answers 'OK', 'NO_ACCESS' or 'INVALID_INPUT'.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_monthly_cost_save(p_session TEXT, p_rows JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_now_month TEXT := to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM');
  r JSONB;
  v_month TEXT;
  v_sal NUMERIC; v_conv NUMERIC; v_oth NUMERIC; v_note TEXT;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 OR jsonb_array_length(p_rows) > 12 THEN
    RETURN 'INVALID_INPUT';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_month := r->>'month';
    IF v_month IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' OR v_month > v_now_month THEN RETURN 'INVALID_INPUT'; END IF;
    BEGIN
      v_sal  := COALESCE((r->>'salary')::NUMERIC, 0);
      v_conv := COALESCE((r->>'conveyance')::NUMERIC, 0);
      v_oth  := COALESCE((r->>'others')::NUMERIC, 0);
    EXCEPTION WHEN others THEN RETURN 'INVALID_INPUT';
    END;
    v_note := left(btrim(COALESCE(r->>'othersNote', '')), 200);
    IF v_sal < 0 OR v_conv < 0 OR v_oth < 0 OR v_sal > 10000000 OR v_conv > 10000000 OR v_oth > 10000000 THEN RETURN 'INVALID_INPUT'; END IF;
    IF v_oth > 0 AND v_note = '' THEN RETURN 'INVALID_INPUT'; END IF;

    INSERT INTO public.staff_monthly_cost (user_id, emp_id, month, salary, conveyance, others, others_note)
    VALUES (v_user.id, v_user.emp_id, v_month, v_sal, v_conv, v_oth, v_note)
    ON CONFLICT (user_id, month) DO UPDATE
      SET emp_id = EXCLUDED.emp_id, salary = EXCLUDED.salary, conveyance = EXCLUDED.conveyance,
          others = EXCLUDED.others, others_note = EXCLUDED.others_note, updated_at = now();
  END LOOP;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- Everyone, for one financial year: every active non-Admin user (so the ones
-- who have not submitted show up too) with their rows of that year.
-- Admin, Assistant Director and above only; NULL for anyone else.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_monthly_cost_all(p_session TEXT, p_fy_start INT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_from TEXT := format('%s-07', p_fy_start);
  v_to   TEXT := format('%s-06', p_fy_start + 1);
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL THEN RETURN NULL; END IF;
  IF NOT (v_user.role = 'ADMIN' OR v_user.designation IN ('Assistant Director', 'Deputy Director', 'Director', 'Partner')) THEN
    RETURN NULL;
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'userId', u.id, 'empId', u.emp_id, 'name', u.name, 'designation', u.designation,
      'rows', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'month', c.month, 'salary', c.salary, 'conveyance', c.conveyance,
          'others', c.others, 'othersNote', c.others_note,
          'submittedAt', c.submitted_at, 'updatedAt', c.updated_at
        ) ORDER BY c.month)
        FROM public.staff_monthly_cost c
        WHERE c.user_id = u.id AND c.month BETWEEN v_from AND v_to
      ), '[]'::jsonb)
    ) ORDER BY u.name)
    FROM public.users u
    WHERE u.status = 'ACTIVE' AND COALESCE(u.role, 'USER') <> 'ADMIN'
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_all(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_all(TEXT, INT) TO anon, authenticated;
