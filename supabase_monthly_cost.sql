-- ============================================================================
-- MONTHLY COST: each staff member enters their own Salary / Allowance,
-- Conveyance and Others (BDT) for every month. Replaces the Google Form
-- "July to November Financial Collection Form".
-- Run once in Supabase Dashboard -> SQL Editor, AFTER supabase_manpower_salary.sql
-- and supabase_staff_records.sql. Safe to run again.
--
-- Who may do what (checked here, in the database):
--   * Every active user: read and save ONLY their own rows. Identity comes from
--     the login session, never from a typed ID.
--   * Admin, Assistant Director and above: read everyone's rows (and who has
--     not submitted) for a financial year, for the review table and Excel export,
--     and make one-person links for staff who left and have no account.
--   * Someone holding a link: read and fill ONLY the months on that link, once,
--     before it expires. The link's secret is never stored, only its SHA-256 hash.
-- Amounts must be numbers between 0 and 10,000,000. Others needs a short note.
-- A month can be saved only after it has ended (Dhaka time): December opens on 1 January.
-- The tables are closed to the website's anon key; the functions below are the only way in.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.staff_monthly_cost (
  user_id TEXT REFERENCES public.users(id) ON DELETE CASCADE,  -- NULL for staff who filled a link (no account)
  emp_id TEXT NOT NULL,                                        -- upper case, e.g. STD-001820
  owner_key TEXT GENERATED ALWAYS AS (COALESCE(user_id, 'emp:' || emp_id)) STORED,
  month TEXT NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),   -- 'YYYY-MM'
  salary NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (salary >= 0 AND salary <= 10000000),
  conveyance NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (conveyance >= 0 AND conveyance <= 10000000),
  others NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (others >= 0 AND others <= 10000000),
  others_note TEXT NOT NULL DEFAULT '' CHECK (length(others_note) <= 200),
  source TEXT NOT NULL DEFAULT 'PORTAL' CHECK (source IN ('PORTAL', 'LINK')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_key, month)
);
CREATE INDEX IF NOT EXISTS staff_monthly_cost_month_idx ON public.staff_monthly_cost (month);
CREATE INDEX IF NOT EXISTS staff_monthly_cost_emp_idx ON public.staff_monthly_cost (emp_id);
ALTER TABLE public.staff_monthly_cost ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_monthly_cost FROM anon, authenticated;

-- One-person links for staff who left before they could use the portal
CREATE TABLE IF NOT EXISTS public.monthly_cost_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,                 -- sha256 of the secret in the link
  emp_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  designation TEXT NOT NULL DEFAULT '',
  months TEXT[] NOT NULL CHECK (cardinality(months) BETWEEN 1 AND 12),
  expires_at TIMESTAMPTZ NOT NULL,
  created_by TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS monthly_cost_links_emp_idx ON public.monthly_cost_links (emp_id);
ALTER TABLE public.monthly_cost_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_cost_links FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- Helpers (not callable from the website)
-- ----------------------------------------------------------------------------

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

CREATE OR REPLACE FUNCTION public._monthly_cost_is_reviewer(p_user public.users)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE
AS $$
  -- strictly true / false: a NULL role or designation must never count as access
  SELECT COALESCE(p_user.id IS NOT NULL AND (COALESCE(p_user.role, '') = 'ADMIN'
    OR COALESCE(p_user.designation, '') IN ('Assistant Director', 'Deputy Director', 'Director', 'Partner')), false)
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_is_reviewer(public.users) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._monthly_cost_month_now()
RETURNS TEXT
LANGUAGE sql STABLE
AS $$ SELECT to_char(now() AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM') $$;
REVOKE ALL ON FUNCTION public._monthly_cost_month_now() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._monthly_cost_row_json(c public.staff_monthly_cost)
RETURNS JSONB
LANGUAGE sql IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'month', c.month, 'salary', c.salary, 'conveyance', c.conveyance,
    'others', c.others, 'othersNote', c.others_note, 'source', c.source,
    'submittedAt', c.submitted_at, 'updatedAt', c.updated_at)
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_row_json(public.staff_monthly_cost) FROM PUBLIC, anon, authenticated;

-- Checks every row first, then writes them all (so a bad row saves nothing).
-- p_allowed NULL = any month up to this month. Answers 'OK' or 'INVALID_INPUT'.
CREATE OR REPLACE FUNCTION public._monthly_cost_write(p_user_id TEXT, p_emp_id TEXT, p_source TEXT, p_rows JSONB, p_allowed TEXT[])
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now_month TEXT := public._monthly_cost_month_now();
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
  r JSONB;
  v_month TEXT;
  v_sal NUMERIC; v_conv NUMERIC; v_oth NUMERIC; v_note TEXT;
  v_clean JSONB := '[]'::jsonb;
BEGIN
  IF v_emp = '' THEN RETURN 'INVALID_INPUT'; END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 OR jsonb_array_length(p_rows) > 12 THEN
    RETURN 'INVALID_INPUT';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(r) <> 'object' THEN RETURN 'INVALID_INPUT'; END IF;
    v_month := r->>'month';
    IF v_month IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' OR v_month >= v_now_month THEN RETURN 'INVALID_INPUT'; END IF;
    IF p_allowed IS NOT NULL AND NOT (v_month = ANY (p_allowed)) THEN RETURN 'INVALID_INPUT'; END IF;
    IF v_clean @> jsonb_build_array(jsonb_build_object('month', v_month)) THEN RETURN 'INVALID_INPUT'; END IF;  -- same month twice
    BEGIN
      v_sal  := COALESCE((r->>'salary')::NUMERIC, 0);
      v_conv := COALESCE((r->>'conveyance')::NUMERIC, 0);
      v_oth  := COALESCE((r->>'others')::NUMERIC, 0);
    EXCEPTION WHEN OTHERS THEN RETURN 'INVALID_INPUT';
    END;
    -- 'NaN' casts to NUMERIC, so check it is a real number in range
    IF v_sal IS NULL OR v_conv IS NULL OR v_oth IS NULL
       OR v_sal = 'NaN'::NUMERIC OR v_conv = 'NaN'::NUMERIC OR v_oth = 'NaN'::NUMERIC
       OR v_sal < 0 OR v_conv < 0 OR v_oth < 0
       OR v_sal > 10000000 OR v_conv > 10000000 OR v_oth > 10000000 THEN
      RETURN 'INVALID_INPUT';
    END IF;
    v_note := left(btrim(COALESCE(r->>'othersNote', '')), 200);
    IF v_oth > 0 AND v_note = '' THEN RETURN 'INVALID_INPUT'; END IF;
    IF v_oth = 0 THEN v_note := ''; END IF;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'month', v_month, 'salary', round(v_sal, 2), 'conveyance', round(v_conv, 2), 'others', round(v_oth, 2), 'note', v_note));
  END LOOP;

  FOR r IN SELECT * FROM jsonb_array_elements(v_clean) LOOP
    INSERT INTO public.staff_monthly_cost (user_id, emp_id, month, salary, conveyance, others, others_note, source)
    VALUES (p_user_id, v_emp, r->>'month', (r->>'salary')::NUMERIC, (r->>'conveyance')::NUMERIC, (r->>'others')::NUMERIC, r->>'note', p_source)
    ON CONFLICT (owner_key, month) DO UPDATE
      SET emp_id = EXCLUDED.emp_id, salary = EXCLUDED.salary, conveyance = EXCLUDED.conveyance,
          others = EXCLUDED.others, others_note = EXCLUDED.others_note, source = EXCLUDED.source, updated_at = now();
  END LOOP;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_write(TEXT, TEXT, TEXT, JSONB, TEXT[]) FROM PUBLIC, anon, authenticated;

-- Manpower salary / conveyance of one staff ID, as a starting point (NULL when none)
CREATE OR REPLACE FUNCTION public._monthly_cost_defaults(p_emp_id TEXT)
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT jsonb_build_object('salary', m.salary, 'conveyance', m.conveyance)
  FROM public.manpower_salary m WHERE upper(m.emp_id) = upper(btrim(p_emp_id)) LIMIT 1
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_defaults(TEXT) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Logged-in staff: my own rows for one financial year (July p_fy_start .. June
-- p_fy_start+1), plus my Manpower salary / conveyance as a starting point.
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
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL OR p_fy_start IS NULL OR p_fy_start NOT BETWEEN 2000 AND 2100 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'defaults', public._monthly_cost_defaults(v_user.emp_id),
    'rows', COALESCE((
      SELECT jsonb_agg(public._monthly_cost_row_json(c) ORDER BY c.month)
      FROM public.staff_monthly_cost c
      WHERE c.user_id = v_user.id
        AND c.month BETWEEN format('%s-07', p_fy_start) AND format('%s-06', p_fy_start + 1)
    ), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_mine(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_mine(TEXT, INT) TO anon, authenticated;

-- Save my rows. p_rows = [{ month, salary, conveyance, others, othersNote }].
-- Answers 'OK', 'NO_ACCESS' or 'INVALID_INPUT'.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_save(p_session TEXT, p_rows JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  -- Admin has no salary of their own here
  IF v_user.role = 'ADMIN' THEN RETURN 'NO_ACCESS'; END IF;
  RETURN public._monthly_cost_write(v_user.id, v_user.emp_id, 'PORTAL', p_rows, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- Admin, Assistant Director and above: everyone for one financial year.
-- Every active non-Admin user (so the ones who have not submitted show up too),
-- plus everyone who was sent a link (staff who left), with their rows.
-- NULL for anyone else.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.app_monthly_cost_all(p_session TEXT, p_fy_start INT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_from TEXT;
  v_to   TEXT;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF public._monthly_cost_is_reviewer(v_user) IS NOT TRUE OR p_fy_start IS NULL OR p_fy_start NOT BETWEEN 2000 AND 2100 THEN RETURN NULL; END IF;
  v_from := format('%s-07', p_fy_start);
  v_to   := format('%s-06', p_fy_start + 1);
  RETURN COALESCE((
    SELECT jsonb_agg(p.obj ORDER BY p.obj->>'name')
    FROM (
      SELECT jsonb_build_object(
        'userId', u.id, 'empId', u.emp_id, 'name', u.name, 'designation', u.designation, 'viaLink', false,
        'active', u.status = 'ACTIVE',
        'rows', COALESCE((
          SELECT jsonb_agg(public._monthly_cost_row_json(c) ORDER BY c.month)
          FROM public.staff_monthly_cost c
          WHERE c.user_id = u.id AND c.month BETWEEN v_from AND v_to
        ), '[]'::jsonb)) AS obj
      FROM public.users u
      WHERE COALESCE(u.role, 'USER') <> 'ADMIN'
        -- active staff, and anyone who has since left but saved months this year
        AND (u.status = 'ACTIVE' OR EXISTS (
          SELECT 1 FROM public.staff_monthly_cost c WHERE c.user_id = u.id AND c.month BETWEEN v_from AND v_to))
      UNION ALL
      SELECT jsonb_build_object(
        'userId', 'link:' || l.emp_id, 'empId', l.emp_id, 'name', l.name, 'designation', l.designation, 'viaLink', true,
        'active', false, 'months', to_jsonb(l.months),   -- they are only expected for these months
        'rows', COALESCE((
          SELECT jsonb_agg(public._monthly_cost_row_json(c) ORDER BY c.month)
          FROM public.staff_monthly_cost c
          WHERE c.user_id IS NULL AND c.emp_id = l.emp_id AND c.month BETWEEN v_from AND v_to
        ), '[]'::jsonb))
      FROM (
        -- one entry per person sent a link for this year: name from their latest link,
        -- months = every month on their links that were not cancelled
        SELECT DISTINCT ON (k.emp_id) k.emp_id, k.name, k.designation,
          ARRAY(
            SELECT DISTINCT m FROM public.monthly_cost_links k2, unnest(k2.months) m
            WHERE k2.emp_id = k.emp_id AND k2.revoked_at IS NULL AND m BETWEEN v_from AND v_to
            ORDER BY m
          ) AS months
        FROM public.monthly_cost_links k
        WHERE EXISTS (SELECT 1 FROM unnest(k.months) m WHERE m BETWEEN v_from AND v_to)
          -- someone who rejoined is listed once, under their account
          AND NOT EXISTS (SELECT 1 FROM public.users u WHERE upper(u.emp_id) = k.emp_id AND u.status = 'ACTIVE')
        ORDER BY k.emp_id, k.created_at DESC
      ) l
    ) p
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_all(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_all(TEXT, INT) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- LINKS for staff who left (Admin, Assistant Director and above)
-- ----------------------------------------------------------------------------

-- Look up a staff ID in the HR records to fill the name and designation.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_lookup(p_session TEXT, p_emp_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF public._monthly_cost_is_reviewer(v_user) IS NOT TRUE OR v_emp = '' THEN RETURN NULL; END IF;
  RETURN (
    SELECT jsonb_build_object('name', COALESCE(s.name, ''), 'designation', COALESCE(s.designation, ''),
      'hasAccount', EXISTS (SELECT 1 FROM public.users u WHERE upper(u.emp_id) = v_emp AND u.status = 'ACTIVE'))
    FROM (SELECT 1) one
    LEFT JOIN public.staff_records s ON upper(s.emp_id) = v_emp
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_lookup(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_lookup(TEXT, TEXT) TO anon, authenticated;

-- Make a link. Answers { token } (the secret, shown once) or { error }.
-- Any earlier open link for the same staff ID is revoked, so only one works at a time.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_create(
  p_session TEXT, p_emp_id TEXT, p_name TEXT, p_designation TEXT, p_months TEXT[], p_days INT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
  v_name TEXT := btrim(COALESCE(p_name, ''));
  v_now_month TEXT := public._monthly_cost_month_now();
  v_token TEXT;
  m TEXT;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF public._monthly_cost_is_reviewer(v_user) IS NOT TRUE THEN RETURN jsonb_build_object('error', 'NO_ACCESS'); END IF;
  IF v_emp !~ '^[A-Z]{2,5}-?\d{1,8}$' OR v_name = '' OR length(v_name) > 120 THEN
    RETURN jsonb_build_object('error', 'INVALID_INPUT');
  END IF;
  IF p_days IS NULL OR p_days NOT BETWEEN 1 AND 30 THEN RETURN jsonb_build_object('error', 'INVALID_INPUT'); END IF;
  IF p_months IS NULL OR cardinality(p_months) NOT BETWEEN 1 AND 12 THEN RETURN jsonb_build_object('error', 'INVALID_INPUT'); END IF;
  FOREACH m IN ARRAY p_months LOOP
    IF m IS NULL OR m !~ '^\d{4}-(0[1-9]|1[0-2])$' OR m >= v_now_month THEN RETURN jsonb_build_object('error', 'INVALID_INPUT'); END IF;
  END LOOP;
  -- people who can log in fill the tab themselves
  IF EXISTS (SELECT 1 FROM public.users u WHERE upper(u.emp_id) = v_emp AND u.status = 'ACTIVE') THEN
    RETURN jsonb_build_object('error', 'HAS_ACCOUNT');
  END IF;

  UPDATE public.monthly_cost_links SET revoked_at = now()
  WHERE emp_id = v_emp AND revoked_at IS NULL AND submitted_at IS NULL;

  v_token := encode(gen_random_bytes(24), 'hex');   -- 192 bits
  INSERT INTO public.monthly_cost_links (token_hash, emp_id, name, designation, months, expires_at, created_by)
  VALUES (encode(digest(v_token, 'sha256'), 'hex'), v_emp, v_name, left(btrim(COALESCE(p_designation, '')), 60),
          (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(p_months) x), now() + make_interval(days => p_days), v_user.id);
  RETURN jsonb_build_object('token', v_token);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_create(TEXT, TEXT, TEXT, TEXT, TEXT[], INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_create(TEXT, TEXT, TEXT, TEXT, TEXT[], INT) TO anon, authenticated;

-- Every link with its state (never the secret). NULL for anyone else.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_list(p_session TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF public._monthly_cost_is_reviewer(v_user) IS NOT TRUE THEN RETURN NULL; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', l.id, 'empId', l.emp_id, 'name', l.name, 'designation', l.designation, 'months', to_jsonb(l.months),
      'createdAt', l.created_at, 'expiresAt', l.expires_at, 'submittedAt', l.submitted_at, 'revokedAt', l.revoked_at,
      'createdBy', (SELECT u.name FROM public.users u WHERE u.id = l.created_by),
      'state', CASE WHEN l.submitted_at IS NOT NULL THEN 'SUBMITTED'
                    WHEN l.revoked_at IS NOT NULL THEN 'REVOKED'
                    WHEN l.expires_at <= now() THEN 'EXPIRED'
                    ELSE 'OPEN' END
    ) ORDER BY l.created_at DESC)
    FROM public.monthly_cost_links l
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_list(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_list(TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_revoke(p_session TEXT, p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF public._monthly_cost_is_reviewer(v_user) IS NOT TRUE THEN RETURN 'NO_ACCESS'; END IF;
  UPDATE public.monthly_cost_links SET revoked_at = now()
  WHERE id = p_id AND revoked_at IS NULL AND submitted_at IS NULL;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_revoke(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_revoke(TEXT, UUID) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- PUBLIC (no login): the page the link opens.
-- ----------------------------------------------------------------------------

-- What the link is for. Answers { state: 'OPEN', ... } with the person's details,
-- or just { state } = 'INVALID' | 'EXPIRED' | 'SUBMITTED' | 'REVOKED' with nothing else.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_get(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  l public.monthly_cost_links%ROWTYPE;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{48}$' THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  SELECT * INTO l FROM public.monthly_cost_links WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex');
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  IF l.submitted_at IS NOT NULL THEN RETURN jsonb_build_object('state', 'SUBMITTED', 'name', l.name); END IF;
  IF l.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('state', 'REVOKED'); END IF;
  IF l.expires_at <= now() THEN RETURN jsonb_build_object('state', 'EXPIRED'); END IF;
  RETURN jsonb_build_object(
    'state', 'OPEN', 'empId', l.emp_id, 'name', l.name, 'designation', l.designation,
    'months', to_jsonb(l.months), 'expiresAt', l.expires_at,
    'defaults', public._monthly_cost_defaults(l.emp_id)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_get(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_get(TEXT) TO anon, authenticated;

-- Submit once. Answers 'OK', 'INVALID_INPUT', or the link state when it cannot be used.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_link_submit(p_token TEXT, p_rows JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  l public.monthly_cost_links%ROWTYPE;
  v_result TEXT;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[0-9a-f]{48}$' THEN RETURN 'INVALID'; END IF;
  -- lock the link row so two tabs cannot both submit
  SELECT * INTO l FROM public.monthly_cost_links WHERE token_hash = encode(digest(p_token, 'sha256'), 'hex') FOR UPDATE;
  IF NOT FOUND THEN RETURN 'INVALID'; END IF;
  IF l.submitted_at IS NOT NULL THEN RETURN 'SUBMITTED'; END IF;
  IF l.revoked_at IS NOT NULL THEN RETURN 'REVOKED'; END IF;
  IF l.expires_at <= now() THEN RETURN 'EXPIRED'; END IF;
  -- every month on the link must be filled
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) <> cardinality(l.months) THEN RETURN 'INVALID_INPUT'; END IF;

  v_result := public._monthly_cost_write(NULL, l.emp_id, 'LINK', p_rows, l.months);
  IF v_result <> 'OK' THEN RETURN v_result; END IF;
  UPDATE public.monthly_cost_links SET submitted_at = now() WHERE id = l.id;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_link_submit(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_link_submit(TEXT, JSONB) TO anon, authenticated;
