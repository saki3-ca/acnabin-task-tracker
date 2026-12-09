-- ============================================================================
-- MONTHLY COST: each staff member enters their own Salary / Allowance,
-- Conveyance and Others (BDT) for every month. Replaces the Google Form
-- "July to November Financial Collection Form".
-- Run once in Supabase Dashboard -> SQL Editor, AFTER supabase_manpower_salary.sql,
-- supabase_staff_records.sql and supabase_tab_access.sql. Safe to run again.
--
-- Who may do what (checked here, in the database):
--   * Every active user: read and save ONLY their own rows. Identity comes from
--     the login session, never from a typed ID.
--   * Admin, Assistant Director and above: read everyone's rows (and who has
--     not submitted) for a financial year, for the review table and Excel export,
--   * Admin only: make a shared link for staff who left and have no account, and
--     approve or reject what they send.
--   * Anyone with the shared link: send their own monthly cost while the link is open.
--     It does NOT go into the data until Admin approves it. They can never read
--     anything back (not even Manpower salaries). The link's secret is never stored,
--     only its SHA-256 hash.
--   * Admin Panel -> Tab Access can limit who sees the tab (section at the end).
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

-- An earlier version of this file had one-person links; the shared link below replaces them.
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_lookup(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_create(TEXT, TEXT, TEXT, TEXT, TEXT[], INT);
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_list(TEXT);
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_revoke(TEXT, UUID);
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_get(TEXT);
DROP FUNCTION IF EXISTS public.app_monthly_cost_link_submit(TEXT, JSONB);
DROP FUNCTION IF EXISTS public._monthly_cost_write(TEXT, TEXT, TEXT, JSONB, TEXT[]);
DROP TABLE IF EXISTS public.monthly_cost_links;

-- Shared links (one link for everyone who left; Admin can close it any time)
CREATE TABLE IF NOT EXISTS public.monthly_cost_forms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,                 -- sha256 of the secret in the link
  fy_start INT NOT NULL CHECK (fy_start BETWEEN 2000 AND 2100),
  expires_at TIMESTAMPTZ NOT NULL,
  created_by TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
ALTER TABLE public.monthly_cost_forms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_cost_forms FROM anon, authenticated;

-- What people send through a shared link. Waits here until Admin approves it.
CREATE TABLE IF NOT EXISTS public.monthly_cost_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id UUID NOT NULL REFERENCES public.monthly_cost_forms(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 120),
  emp_id TEXT NOT NULL DEFAULT '' CHECK (length(emp_id) <= 20),   -- as typed (may be empty)
  designation TEXT NOT NULL DEFAULT '' CHECK (length(designation) <= 60),
  contact TEXT NOT NULL DEFAULT '' CHECK (length(contact) <= 120),  -- mobile or email, to reach them
  rows JSONB NOT NULL,                                               -- checked amounts, see _monthly_cost_clean
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  approved_emp_id TEXT,                                              -- the ID the months were saved under
  approved_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  review_note TEXT NOT NULL DEFAULT '' CHECK (length(review_note) <= 300),
  reviewed_by TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS monthly_cost_requests_status_idx ON public.monthly_cost_requests (status, created_at);
CREATE INDEX IF NOT EXISTS monthly_cost_requests_emp_idx ON public.monthly_cost_requests (approved_emp_id);
ALTER TABLE public.monthly_cost_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_cost_requests FROM anon, authenticated;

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

-- Checks a list of months and amounts. Answers the cleaned list, or NULL when anything is wrong.
-- p_allowed NULL = any month that has ended.
CREATE OR REPLACE FUNCTION public._monthly_cost_clean(p_rows JSONB, p_allowed TEXT[])
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_now_month TEXT := public._monthly_cost_month_now();
  r JSONB;
  v_month TEXT;
  v_sal NUMERIC; v_conv NUMERIC; v_oth NUMERIC; v_note TEXT;
  v_clean JSONB := '[]'::jsonb;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 OR jsonb_array_length(p_rows) > 12 THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    IF jsonb_typeof(r) <> 'object' THEN RETURN NULL; END IF;
    v_month := r->>'month';
    -- a month can be filled only once it has ended
    IF v_month IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' OR v_month >= v_now_month THEN RETURN NULL; END IF;
    IF p_allowed IS NOT NULL AND NOT (v_month = ANY (p_allowed)) THEN RETURN NULL; END IF;
    IF v_clean @> jsonb_build_array(jsonb_build_object('month', v_month)) THEN RETURN NULL; END IF;  -- same month twice
    BEGIN
      v_sal  := COALESCE((r->>'salary')::NUMERIC, 0);
      v_conv := COALESCE((r->>'conveyance')::NUMERIC, 0);
      v_oth  := COALESCE((r->>'others')::NUMERIC, 0);
    EXCEPTION WHEN OTHERS THEN RETURN NULL;
    END;
    -- 'NaN' casts to NUMERIC, so check it is a real number in range
    IF v_sal IS NULL OR v_conv IS NULL OR v_oth IS NULL
       OR v_sal = 'NaN'::NUMERIC OR v_conv = 'NaN'::NUMERIC OR v_oth = 'NaN'::NUMERIC
       OR v_sal < 0 OR v_conv < 0 OR v_oth < 0
       OR v_sal > 10000000 OR v_conv > 10000000 OR v_oth > 10000000 THEN
      RETURN NULL;
    END IF;
    v_note := left(btrim(COALESCE(r->>'othersNote', '')), 200);
    IF v_oth > 0 AND v_note = '' THEN RETURN NULL; END IF;
    IF v_oth = 0 THEN v_note := ''; END IF;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object(
      'month', v_month, 'salary', round(v_sal, 2), 'conveyance', round(v_conv, 2), 'others', round(v_oth, 2), 'othersNote', v_note));
  END LOOP;
  RETURN v_clean;
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_clean(JSONB, TEXT[]) FROM PUBLIC, anon, authenticated;

-- Checks every row first, then writes them all (so a bad row saves nothing). Answers 'OK' or 'INVALID_INPUT'.
CREATE OR REPLACE FUNCTION public._monthly_cost_write(p_user_id TEXT, p_emp_id TEXT, p_source TEXT, p_rows JSONB)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
  v_clean JSONB := public._monthly_cost_clean(p_rows, NULL);
  r JSONB;
BEGIN
  IF v_emp = '' OR v_clean IS NULL THEN RETURN 'INVALID_INPUT'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(v_clean) LOOP
    INSERT INTO public.staff_monthly_cost (user_id, emp_id, month, salary, conveyance, others, others_note, source)
    VALUES (p_user_id, v_emp, r->>'month', (r->>'salary')::NUMERIC, (r->>'conveyance')::NUMERIC, (r->>'others')::NUMERIC, r->>'othersNote', p_source)
    ON CONFLICT (owner_key, month) DO UPDATE
      SET emp_id = EXCLUDED.emp_id, salary = EXCLUDED.salary, conveyance = EXCLUDED.conveyance,
          others = EXCLUDED.others, others_note = EXCLUDED.others_note, source = EXCLUDED.source, updated_at = now();
  END LOOP;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_write(TEXT, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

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
  IF NOT public._monthly_cost_tab_ok(v_user) THEN RETURN NULL; END IF;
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
  IF v_user.id IS NULL OR NOT public._monthly_cost_tab_ok(v_user) THEN RETURN 'NO_ACCESS'; END IF;
  -- Admin and Partners have no salary of their own here (same rule as Manpower headcount)
  IF v_user.role = 'ADMIN' OR lower(btrim(COALESCE(v_user.designation, ''))) = 'partner' THEN RETURN 'NO_ACCESS'; END IF;
  RETURN public._monthly_cost_write(v_user.id, v_user.emp_id, 'PORTAL', p_rows);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_save(TEXT, JSONB) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- Admin, Assistant Director and above: everyone for one financial year.
-- Every active non-Admin user (so the ones who have not submitted show up too),
-- plus staff who left whose shared-link entries Admin approved, with their rows.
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
  IF NOT public._monthly_cost_tab_ok(v_user) THEN RETURN NULL; END IF;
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
        AND lower(btrim(COALESCE(u.designation, ''))) <> 'partner'   -- Partners are not staff cost (as in Manpower)
        -- active staff, and anyone who has since left but saved months this year
        AND (u.status = 'ACTIVE' OR EXISTS (
          SELECT 1 FROM public.staff_monthly_cost c WHERE c.user_id = u.id AND c.month BETWEEN v_from AND v_to))
      UNION ALL
      SELECT jsonb_build_object(
        'userId', 'link:' || l.emp_id, 'empId', l.emp_id, 'name', l.name, 'designation', l.designation, 'viaLink', true,
        'active', false, 'months', to_jsonb(l.months),   -- only expected for the months they sent
        'rows', COALESCE((
          SELECT jsonb_agg(public._monthly_cost_row_json(c) ORDER BY c.month)
          FROM public.staff_monthly_cost c
          WHERE c.user_id IS NULL AND c.emp_id = l.emp_id AND c.month BETWEEN v_from AND v_to
        ), '[]'::jsonb))
      FROM (
        -- staff who left (no account) with approved entries this year: name from their latest approved entry
        SELECT DISTINCT ON (q.approved_emp_id) q.approved_emp_id AS emp_id, q.name, q.designation,
          ARRAY(
            SELECT c.month FROM public.staff_monthly_cost c
            WHERE c.user_id IS NULL AND c.emp_id = q.approved_emp_id AND c.month BETWEEN v_from AND v_to
            ORDER BY c.month
          ) AS months
        FROM public.monthly_cost_requests q
        WHERE q.status = 'APPROVED' AND q.approved_user_id IS NULL
          AND EXISTS (SELECT 1 FROM public.staff_monthly_cost c
                      WHERE c.user_id IS NULL AND c.emp_id = q.approved_emp_id AND c.month BETWEEN v_from AND v_to)
        ORDER BY q.approved_emp_id, q.reviewed_at DESC
      ) l
    ) p
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_all(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_all(TEXT, INT) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- SHARED LINK for staff who left (Admin only)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._monthly_cost_admin(p_session TEXT)
RETURNS public.users
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
BEGIN
  v_user := public._monthly_cost_caller(p_session);
  IF v_user.id IS NULL OR COALESCE(v_user.role, '') <> 'ADMIN' THEN RETURN NULL; END IF;
  RETURN v_user;
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_admin(TEXT) FROM PUBLIC, anon, authenticated;

-- Make a shared link for one financial year. Answers { token } (the secret, shown once) or { error }.
-- The link's secret -> its stored hash. Accepts the short code (8 letters/digits, any case,
-- spaces or dashes ignored) and the older long 48-character links. NULL if it is neither.
CREATE OR REPLACE FUNCTION public._monthly_cost_form_hash(p_token TEXT)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE
SET search_path = public, extensions
AS $$
DECLARE
  v TEXT;
BEGIN
  IF p_token ~ '^[0-9a-f]{48}$' THEN RETURN encode(digest(p_token, 'sha256'), 'hex'); END IF;
  v := upper(regexp_replace(COALESCE(p_token, ''), '[\s-]', '', 'g'));
  IF v ~ '^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$' THEN RETURN encode(digest(v, 'sha256'), 'hex'); END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_form_hash(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.app_monthly_cost_form_create(p_session TEXT, p_fy_start INT, p_days INT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_token TEXT;
  v_abc CONSTANT TEXT := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
BEGIN
  v_user := public._monthly_cost_admin(p_session);
  IF v_user.id IS NULL THEN RETURN jsonb_build_object('error', 'NO_ACCESS'); END IF;
  IF p_fy_start IS NULL OR p_fy_start NOT BETWEEN 2000 AND 2100 OR p_days IS NULL OR p_days NOT BETWEEN 1 AND 60 THEN
    RETURN jsonb_build_object('error', 'INVALID_INPUT');
  END IF;
  -- short code people can type: 8 characters with no look-alikes (no 0/O, 1/I/L); 31^8 = about 850 billion.
  -- Admin still approves every entry, and the submit limits below stop a leaked code flooding the list.
  LOOP
    SELECT string_agg(substr(v_abc, (get_byte(b.r, i) % 31) + 1, 1), '' ORDER BY i) INTO v_token
    FROM (SELECT gen_random_bytes(64) AS r) b, generate_series(0, 63) i
    WHERE get_byte(b.r, i) < 248;                    -- 248 = 8 x 31, so every character is equally likely
    v_token := left(v_token, 8);
    CONTINUE WHEN length(v_token) < 8;
    BEGIN
      INSERT INTO public.monthly_cost_forms (token_hash, fy_start, expires_at, created_by)
      VALUES (encode(digest(v_token, 'sha256'), 'hex'), p_fy_start, now() + make_interval(days => p_days), v_user.id);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- the same code was made before: pick another
    END;
  END LOOP;
  RETURN jsonb_build_object('token', v_token);
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_form_create(TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_form_create(TEXT, INT, INT) TO anon, authenticated;

-- Close a shared link: it stops taking new entries (entries already sent stay for review).
CREATE OR REPLACE FUNCTION public.app_monthly_cost_form_close(p_session TEXT, p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  UPDATE public.monthly_cost_forms SET closed_at = now() WHERE id = p_id AND closed_at IS NULL;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_form_close(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_form_close(TEXT, UUID) TO anon, authenticated;

-- Admin view: every shared link (never the secret) and every entry sent, with what our
-- records say about the typed ID (HR name, Manpower salary, account) to help check it.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_requests(p_session TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'forms', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', f.id, 'fyStart', f.fy_start, 'createdAt', f.created_at, 'expiresAt', f.expires_at, 'closedAt', f.closed_at,
        'open', f.closed_at IS NULL AND f.expires_at > now(),
        'entries', (SELECT count(*) FROM public.monthly_cost_requests q WHERE q.form_id = f.id)
      ) ORDER BY f.created_at DESC)
      FROM public.monthly_cost_forms f
    ), '[]'::jsonb),
    'requests', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', q.id, 'name', q.name, 'empId', q.emp_id, 'designation', q.designation, 'contact', q.contact,
        'rows', q.rows, 'status', q.status, 'approvedEmpId', q.approved_emp_id, 'reviewNote', q.review_note,
        'reviewedAt', q.reviewed_at, 'createdAt', q.created_at,
        'reviewedBy', (SELECT u.name FROM public.users u WHERE u.id = q.reviewed_by),
        'records', CASE WHEN btrim(q.emp_id) = '' THEN NULL ELSE jsonb_build_object(
          'hrName', (SELECT s.name FROM public.staff_records s WHERE upper(s.emp_id) = upper(btrim(q.emp_id)) LIMIT 1),
          'account', (SELECT u.status FROM public.users u WHERE upper(u.emp_id) = upper(btrim(q.emp_id)) LIMIT 1),
          'manpower', public._monthly_cost_defaults(q.emp_id)
        ) END
      ) ORDER BY (q.status = 'PENDING') DESC, q.created_at DESC)
      FROM public.monthly_cost_requests q
    ), '[]'::jsonb)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_requests(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_requests(TEXT) TO anon, authenticated;

-- Approve or reject one entry. Approving saves its months into the data (so they show in the
-- review and the Excel file) under p_emp_id: the staff ID Admin confirmed, or, when nobody knows
-- it, leave it empty and a NO-ID-... key is made so the person can still be counted.
-- If the ID belongs to an account (active or not), the months are saved under that account.
-- Answers 'OK', 'NO_ACCESS', 'NOT_PENDING' or 'INVALID_INPUT'.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_request_review(
  p_session TEXT, p_id UUID, p_approve BOOLEAN, p_emp_id TEXT, p_name TEXT, p_note TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  q public.monthly_cost_requests%ROWTYPE;
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
  v_name TEXT := btrim(COALESCE(p_name, ''));
  v_uid TEXT;
  v_result TEXT;
BEGIN
  v_user := public._monthly_cost_admin(p_session);
  IF v_user.id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  IF p_approve IS NULL THEN RETURN 'INVALID_INPUT'; END IF;
  SELECT * INTO q FROM public.monthly_cost_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'INVALID_INPUT'; END IF;
  IF q.status <> 'PENDING' THEN RETURN 'NOT_PENDING'; END IF;

  IF NOT p_approve THEN
    UPDATE public.monthly_cost_requests
    SET status = 'REJECTED', review_note = left(btrim(COALESCE(p_note, '')), 300), reviewed_by = v_user.id, reviewed_at = now()
    WHERE id = q.id;
    RETURN 'OK';
  END IF;

  IF v_emp <> '' AND v_emp !~ '^[A-Z]{2,5}-?\d{1,8}$' THEN RETURN 'INVALID_INPUT'; END IF;
  IF v_emp = '' THEN v_emp := 'NO-ID-' || upper(left(replace(q.id::text, '-', ''), 8)); END IF;
  IF v_name = '' THEN v_name := q.name; END IF;
  IF length(v_name) > 120 THEN RETURN 'INVALID_INPUT'; END IF;
  SELECT u.id INTO v_uid FROM public.users u WHERE upper(u.emp_id) = v_emp LIMIT 1;

  v_result := public._monthly_cost_write(v_uid, v_emp, 'LINK', q.rows);
  IF v_result <> 'OK' THEN RETURN v_result; END IF;
  UPDATE public.monthly_cost_requests
  SET status = 'APPROVED', name = v_name, approved_emp_id = v_emp, approved_user_id = v_uid,
      review_note = left(btrim(COALESCE(p_note, '')), 300), reviewed_by = v_user.id, reviewed_at = now()
  WHERE id = q.id;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_request_review(TEXT, UUID, BOOLEAN, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_request_review(TEXT, UUID, BOOLEAN, TEXT, TEXT, TEXT) TO anon, authenticated;

-- Admin only: delete one person's saved month (a mistake). p_person is the review list's userId:
-- the account id, or 'link:<ID>' for someone who left and came in through the shared link.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_delete(p_session TEXT, p_person TEXT, p_month TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_admin public.users;
  v_n INT;
BEGIN
  v_admin := public._monthly_cost_admin(p_session);
  IF v_admin.id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  IF p_person IS NULL OR p_person = '' OR p_month IS NULL OR p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN RETURN 'INVALID_INPUT'; END IF;
  IF p_person LIKE 'link:%' THEN
    DELETE FROM public.staff_monthly_cost WHERE user_id IS NULL AND emp_id = substr(p_person, 6) AND month = p_month;
  ELSE
    DELETE FROM public.staff_monthly_cost WHERE user_id = p_person AND month = p_month;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN CASE WHEN v_n > 0 THEN 'OK' ELSE 'NOT_FOUND' END;
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_delete(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_delete(TEXT, TEXT, TEXT) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- PUBLIC (no login): the page the shared link opens.
-- ----------------------------------------------------------------------------

-- Whether the link is open, and which months can be sent. Gives out nothing else.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_form_get(p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  f public.monthly_cost_forms%ROWTYPE;
  v_now_month TEXT := public._monthly_cost_month_now();
BEGIN
  IF public._monthly_cost_form_hash(p_token) IS NULL THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  SELECT * INTO f FROM public.monthly_cost_forms WHERE token_hash = public._monthly_cost_form_hash(p_token);
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  IF f.closed_at IS NOT NULL OR f.expires_at <= now() THEN RETURN jsonb_build_object('state', 'CLOSED'); END IF;
  RETURN jsonb_build_object(
    'state', 'OPEN', 'expiresAt', f.expires_at,
    'months', (SELECT COALESCE(jsonb_agg(m ORDER BY m), '[]'::jsonb) FROM (
      SELECT to_char(make_date(f.fy_start, 7, 1) + make_interval(months => i), 'YYYY-MM') AS m
      FROM generate_series(0, 11) i) x WHERE m < v_now_month)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_form_get(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_form_get(TEXT) TO anon, authenticated;

-- Send one person's entry. It waits for Admin approval.
-- Answers 'OK', 'INVALID', 'CLOSED', 'INVALID_INPUT', 'DUPLICATE', 'FULL' or 'BUSY'.
CREATE OR REPLACE FUNCTION public.app_monthly_cost_form_submit(
  p_token TEXT, p_name TEXT, p_emp_id TEXT, p_designation TEXT, p_contact TEXT, p_rows JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  f public.monthly_cost_forms%ROWTYPE;
  v_name TEXT := btrim(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'));
  v_emp TEXT := upper(btrim(COALESCE(p_emp_id, '')));
  v_allowed TEXT[];
  v_clean JSONB;
BEGIN
  IF public._monthly_cost_form_hash(p_token) IS NULL THEN RETURN 'INVALID'; END IF;
  SELECT * INTO f FROM public.monthly_cost_forms WHERE token_hash = public._monthly_cost_form_hash(p_token) FOR UPDATE;
  IF NOT FOUND THEN RETURN 'INVALID'; END IF;
  IF f.closed_at IS NOT NULL OR f.expires_at <= now() THEN RETURN 'CLOSED'; END IF;

  IF length(v_name) NOT BETWEEN 2 AND 120 OR length(v_emp) > 20
     OR length(btrim(COALESCE(p_designation, ''))) > 60 OR length(btrim(COALESCE(p_contact, ''))) > 120 THEN
    RETURN 'INVALID_INPUT';
  END IF;
  -- only the months of this link's year that have ended
  v_allowed := ARRAY(SELECT to_char(make_date(f.fy_start, 7, 1) + make_interval(months => i), 'YYYY-MM') FROM generate_series(0, 11) i);
  v_clean := public._monthly_cost_clean(p_rows, v_allowed);
  IF v_clean IS NULL THEN RETURN 'INVALID_INPUT'; END IF;

  -- the same person sending twice while the first is still waiting
  IF EXISTS (SELECT 1 FROM public.monthly_cost_requests q
             WHERE q.form_id = f.id AND q.status = 'PENDING'
               AND lower(q.name) = lower(v_name) AND upper(q.emp_id) = v_emp) THEN
    RETURN 'DUPLICATE';
  END IF;
  -- a link that leaks cannot flood the list
  IF (SELECT count(*) FROM public.monthly_cost_requests q WHERE q.form_id = f.id) >= 300 THEN RETURN 'FULL'; END IF;
  -- and cannot be used to send a burst of entries: at most 30 in any 10 minutes
  IF (SELECT count(*) FROM public.monthly_cost_requests q
      WHERE q.form_id = f.id AND q.created_at > now() - interval '10 minutes') >= 30 THEN RETURN 'BUSY'; END IF;

  INSERT INTO public.monthly_cost_requests (form_id, name, emp_id, designation, contact, rows)
  VALUES (f.id, v_name, v_emp, btrim(COALESCE(p_designation, '')), btrim(COALESCE(p_contact, '')), v_clean);
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_monthly_cost_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_monthly_cost_form_submit(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB) TO anon, authenticated;

-- ============================================================================
-- TAB ACCESS: adds Monthly Cost to Admin Panel -> Tab Access (ALL / ADMIN / Individual / EXCEPT / NONE).
-- Needs supabase_tab_access.sql to have been run before. Until Admin saves a choice,
-- everyone has the tab (the old rule).
-- ============================================================================
ALTER TABLE public.tab_access_mode DROP CONSTRAINT IF EXISTS tab_access_mode_tab_key_check;
ALTER TABLE public.tab_access_mode ADD CONSTRAINT tab_access_mode_tab_key_check CHECK (tab_key IN ('manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost'));
ALTER TABLE public.tab_access_users DROP CONSTRAINT IF EXISTS tab_access_users_tab_key_check;
ALTER TABLE public.tab_access_users ADD CONSTRAINT tab_access_users_tab_key_check CHECK (tab_key IN ('manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost'));
ALTER TABLE public.tab_access_except DROP CONSTRAINT IF EXISTS tab_access_except_tab_key_check;
ALTER TABLE public.tab_access_except ADD CONSTRAINT tab_access_except_tab_key_check CHECK (tab_key IN ('manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost'));

-- May this person use Monthly Cost? Everyone, until Admin saves a choice in Tab Access.
CREATE OR REPLACE FUNCTION public._monthly_cost_tab_ok(p_user public.users)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF p_user.id IS NULL THEN RETURN FALSE; END IF;
  IF public._tab_mode('monthly_cost') IS NULL THEN RETURN TRUE; END IF;
  RETURN COALESCE(public._tab_allowed(p_user, 'monthly_cost'), FALSE);
END;
$$;
REVOKE ALL ON FUNCTION public._monthly_cost_tab_ok(public.users) FROM PUBLIC, anon, authenticated;

-- (the three functions below are the ones from supabase_tab_access.sql with monthly_cost added)
CREATE OR REPLACE FUNCTION public.app_my_tabs(p_session TEXT, p_as_user_id TEXT DEFAULT NULL)
RETURNS JSONB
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
  IF v_user.role = 'ADMIN' AND NULLIF(btrim(COALESCE(p_as_user_id, '')), '') IS NOT NULL THEN
    SELECT u.* INTO v_user FROM public.users u WHERE u.id = btrim(p_as_user_id) AND u.status = 'ACTIVE';
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  RETURN (
    SELECT jsonb_object_agg(k, jsonb_build_object('mode', public._tab_mode(k), 'listed', public._tab_listed(v_user.id, k), 'excluded', public._tab_excluded(v_user.id, k)))
    FROM unnest(ARRAY['manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost']) AS k
  );
END;
$$;

-- Admin only: every tab's saved choice and people list
CREATE OR REPLACE FUNCTION public.app_tab_access_get(p_session TEXT)
RETURNS JSONB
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
  IF NOT FOUND OR v_user.role <> 'ADMIN' THEN RETURN NULL; END IF;
  RETURN (
    SELECT jsonb_object_agg(k, jsonb_build_object('mode', public._tab_mode(k), 'userIds', public._tab_list(k), 'exceptIds', COALESCE((SELECT jsonb_agg(e.user_id) FROM public.tab_access_except e WHERE e.tab_key = k), '[]'::jsonb)))
    FROM unnest(ARRAY['manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost']) AS k
  );
END;
$$;

-- Admin only. p_mode NULL = back to the old rule. p_user_ids / p_except_ids NULL = leave that people list as it is.
-- Returns OK / NO_ACCESS / FORBIDDEN / INVALID_INPUT
DROP FUNCTION IF EXISTS public.app_tab_access_set(TEXT, TEXT, TEXT, JSONB);
CREATE OR REPLACE FUNCTION public.app_tab_access_set(p_session TEXT, p_tab_key TEXT, p_mode TEXT, p_user_ids JSONB, p_except_ids JSONB DEFAULT NULL)
RETURNS TEXT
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
  IF NOT FOUND THEN RETURN 'NO_ACCESS'; END IF;
  IF v_user.role <> 'ADMIN' THEN RETURN 'FORBIDDEN'; END IF;
  IF p_tab_key NOT IN ('manpower', 'firm_costing', 'exam_leave', 'invoices', 'proposals', 'tenders', 'monthly_cost') THEN RETURN 'INVALID_INPUT'; END IF;
  IF p_mode IS NOT NULL AND p_mode NOT IN ('ALL', 'ADMIN', 'INDIVIDUAL', 'EXCEPT', 'NONE') THEN RETURN 'INVALID_INPUT'; END IF;
  IF p_user_ids IS NOT NULL AND jsonb_typeof(p_user_ids) <> 'array' THEN RETURN 'INVALID_INPUT'; END IF;
  IF p_except_ids IS NOT NULL AND jsonb_typeof(p_except_ids) <> 'array' THEN RETURN 'INVALID_INPUT'; END IF;

  IF p_mode IS NULL THEN
    DELETE FROM public.tab_access_mode WHERE tab_key = p_tab_key;
  ELSE
    INSERT INTO public.tab_access_mode (tab_key, mode, updated_by) VALUES (p_tab_key, p_mode, v_user.id)
    ON CONFLICT (tab_key) DO UPDATE SET mode = EXCLUDED.mode, updated_by = EXCLUDED.updated_by, updated_at = now();
  END IF;

  IF p_user_ids IS NOT NULL THEN
    -- Admin never needs to be on a list
    IF p_tab_key = 'proposals' THEN
      DELETE FROM public.proposal_access WHERE user_id IS NOT NULL;
      INSERT INTO public.proposal_access (user_id, granted_by)
      SELECT u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_user_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
    ELSIF p_tab_key = 'invoices' THEN
      DELETE FROM public.invoice_access WHERE user_id IS NOT NULL;
      INSERT INTO public.invoice_access (user_id, granted_by)
      SELECT u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_user_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
    ELSIF p_tab_key = 'tenders' THEN
      DELETE FROM public.tender_agent_access WHERE user_id IS NOT NULL;
      INSERT INTO public.tender_agent_access (user_id, granted_by)
      SELECT u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_user_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
    ELSIF p_tab_key = 'manpower' THEN
      DELETE FROM public.manpower_access WHERE user_id IS NOT NULL;
      INSERT INTO public.manpower_access (user_id, granted_by)
      SELECT u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_user_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
    ELSE
      DELETE FROM public.tab_access_users WHERE tab_key = p_tab_key;
      INSERT INTO public.tab_access_users (tab_key, user_id, granted_by)
      SELECT p_tab_key, u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_user_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
    END IF;
  END IF;

  IF p_except_ids IS NOT NULL THEN
    DELETE FROM public.tab_access_except WHERE tab_key = p_tab_key;
    INSERT INTO public.tab_access_except (tab_key, user_id, granted_by)
    SELECT p_tab_key, u.id, v_user.id FROM public.users u WHERE u.id IN (SELECT jsonb_array_elements_text(p_except_ids)) AND u.role <> 'ADMIN' AND u.status = 'ACTIVE';
  END IF;

  -- keep the old Exam Leave on/off switch in step, so anything still reading it agrees
  IF p_tab_key = 'exam_leave' AND to_regclass('public.app_flags') IS NOT NULL THEN
    IF p_mode IN ('ADMIN', 'NONE') THEN
      INSERT INTO public.app_flags (key, value) VALUES ('exam_leave_enabled', 'false') ON CONFLICT (key) DO UPDATE SET value = 'false';
    ELSIF p_mode IN ('ALL', 'INDIVIDUAL') THEN
      INSERT INTO public.app_flags (key, value) VALUES ('exam_leave_enabled', 'true') ON CONFLICT (key) DO UPDATE SET value = 'true';
    END IF;
  END IF;
  RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.app_my_tabs(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_tab_access_get(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_tab_access_set(TEXT, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_my_tabs(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_tab_access_get(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_tab_access_set(TEXT, TEXT, TEXT, JSONB, JSONB) TO anon, authenticated;
