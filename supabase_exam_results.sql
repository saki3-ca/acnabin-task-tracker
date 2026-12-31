-- ============================================================================
-- Exam Results link for applicants (run once in the Supabase SQL editor)
--
-- Admin Panel > Exam Results: Admin pastes or uploads the result list
-- (Name, Marks, Position; University and CGPA are optional) and gets one link,
-- /result/CODE. Every candidate gets their own Result ID (e.g. ACN-K7M2QX),
-- sent to them by email. On the link they type their Result ID and
-- see ONLY their own row. The list itself never leaves the database.
--
-- Needs: public.users, public.user_sessions and _monthly_cost_admin()
-- (from supabase_monthly_cost.sql, already run). Safe to run again.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.exam_result_sets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT NOT NULL,
  code        TEXT NOT NULL UNIQUE,          -- the /result/CODE part of the link
  is_open     BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON public.exam_result_sets FROM anon, authenticated;
ALTER TABLE public.exam_result_sets ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.exam_results (
  id          BIGSERIAL PRIMARY KEY,
  set_id      UUID NOT NULL REFERENCES public.exam_result_sets(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  access_id   TEXT,                          -- the candidate's Result ID, e.g. ACN-K7M2QX
  university  TEXT,
  cgpa        NUMERIC(4,2),
  marks       NUMERIC(7,2),
  position    INT,
  views       INT NOT NULL DEFAULT 0,
  last_viewed TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS exam_results_set_idx ON public.exam_results(set_id);
-- in case the first version of this file was run: University and CGPA become optional, Result ID added
ALTER TABLE public.exam_results ADD COLUMN IF NOT EXISTS access_id TEXT;
ALTER TABLE public.exam_results ALTER COLUMN university DROP NOT NULL;
ALTER TABLE public.exam_results ALTER COLUMN cgpa DROP NOT NULL;
DROP FUNCTION IF EXISTS public.app_exam_result_check(TEXT, TEXT, TEXT, TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS exam_results_access_idx ON public.exam_results(set_id, access_id);
REVOKE ALL ON public.exam_results FROM anon, authenticated;
ALTER TABLE public.exam_results ENABLE ROW LEVEL SECURITY;

-- failed look-ups, so a leaked link cannot be used to guess names
CREATE TABLE IF NOT EXISTS public.exam_result_misses (
  set_id  UUID NOT NULL REFERENCES public.exam_result_sets(id) ON DELETE CASCADE,
  at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS exam_result_misses_idx ON public.exam_result_misses(set_id, at);
REVOKE ALL ON public.exam_result_misses FROM anon, authenticated;
ALTER TABLE public.exam_result_misses ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- Helpers (not callable from the website)
-- ----------------------------------------------------------------------------

-- "Md. Rahim  Uddin" and "md rahim uddin" are the same name
CREATE OR REPLACE FUNCTION public._exam_norm(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT btrim(regexp_replace(regexp_replace(lower(COALESCE(p, '')), '[^a-z0-9 ]', ' ', 'g'), '\s+', ' ', 'g'));
$$;
REVOKE ALL ON FUNCTION public._exam_norm(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._exam_code(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace(COALESCE(p, ''), '[\s-]', '', 'g'));
$$;
REVOKE ALL ON FUNCTION public._exam_code(TEXT) FROM PUBLIC, anon, authenticated;

-- "acn k7m2qx" and "ACN-K7M2QX" are the same Result ID
CREATE OR REPLACE FUNCTION public._exam_id_norm(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace(COALESCE(p, ''), '[^A-Za-z0-9]', '', 'g'));
$$;
REVOKE ALL ON FUNCTION public._exam_id_norm(TEXT) FROM PUBLIC, anon, authenticated;

-- a new Result ID: ACN- and 6 characters with no look-alikes (no 0/O, 1/I/L); 31^6 = about 890 million
CREATE OR REPLACE FUNCTION public._exam_new_id()
RETURNS TEXT
LANGUAGE plpgsql VOLATILE
SET search_path = public, extensions
AS $$
DECLARE
  v TEXT;
  v_abc CONSTANT TEXT := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
BEGIN
  LOOP
    SELECT string_agg(substr(v_abc, (get_byte(b.r, i) % 31) + 1, 1), '' ORDER BY i) INTO v
    FROM (SELECT gen_random_bytes(32) AS r) b, generate_series(0, 31) i
    WHERE get_byte(b.r, i) < 248;
    IF length(v) >= 6 THEN RETURN 'ACN-' || left(v, 6); END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public._exam_new_id() FROM PUBLIC, anon, authenticated;

-- rows from the Admin screen -> clean rows; NULL if any row is bad
CREATE OR REPLACE FUNCTION public._exam_clean_rows(p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  r JSONB;
  v_out JSONB := '[]'::jsonb;
  v_name TEXT; v_uni TEXT; v_cgpa NUMERIC; v_marks NUMERIC; v_pos INT; v_id TEXT;
  v_ids TEXT[] := '{}';
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 2000 THEN RETURN NULL; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_name := btrim(regexp_replace(COALESCE(r->>'name', ''), '\s+', ' ', 'g'));
    v_uni  := NULLIF(btrim(regexp_replace(COALESCE(r->>'university', ''), '\s+', ' ', 'g')), '');
    v_id   := NULLIF(upper(btrim(COALESCE(r->>'accessId', ''))), '');
    BEGIN
      v_cgpa  := NULLIF(btrim(COALESCE(r->>'cgpa', '')), '')::NUMERIC;
      v_marks := NULLIF(btrim(COALESCE(r->>'marks', '')), '')::NUMERIC;
      v_pos   := NULLIF(btrim(COALESCE(r->>'position', '')), '')::INT;
    EXCEPTION WHEN others THEN RETURN NULL;
    END;
    IF length(v_name) NOT BETWEEN 2 AND 150 OR length(COALESCE(v_uni, '')) > 200
       OR (v_cgpa IS NOT NULL AND (v_cgpa < 0 OR v_cgpa > 5))
       OR (v_id IS NOT NULL AND (length(public._exam_id_norm(v_id)) NOT BETWEEN 4 AND 20 OR public._exam_id_norm(v_id) = ANY(v_ids)))
       OR (v_marks IS NOT NULL AND (v_marks < 0 OR v_marks > 99999))
       OR (v_pos IS NOT NULL AND (v_pos < 1 OR v_pos > 100000)) THEN
      RETURN NULL;
    END IF;
    IF v_id IS NOT NULL THEN v_ids := v_ids || public._exam_id_norm(v_id); END IF;
    v_out := v_out || jsonb_build_array(jsonb_build_object(
      'name', v_name, 'university', v_uni, 'cgpa', round(v_cgpa, 2), 'marks', v_marks, 'position', v_pos, 'accessId', v_id));
  END LOOP;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public._exam_clean_rows(JSONB) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Admin only (Admin Panel > Exam Results)
-- ----------------------------------------------------------------------------

-- every result list with its link code and counts
CREATE OR REPLACE FUNCTION public.app_exam_sets(p_session TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN NULL; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', s.id, 'title', s.title, 'code', s.code, 'open', s.is_open,
      'createdAt', s.created_at, 'updatedAt', s.updated_at,
      'rows', (SELECT count(*) FROM public.exam_results r WHERE r.set_id = s.id),
      'viewed', (SELECT count(*) FROM public.exam_results r WHERE r.set_id = s.id AND r.views > 0)
    ) ORDER BY s.created_at DESC)
    FROM public.exam_result_sets s
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_sets(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_sets(TEXT) TO anon, authenticated;

-- the rows of one list (Admin sees everything)
CREATE OR REPLACE FUNCTION public.app_exam_set_rows(p_session TEXT, p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN NULL; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'name', r.name, 'accessId', r.access_id, 'university', r.university, 'cgpa', r.cgpa, 'marks', r.marks,
      'position', r.position, 'views', r.views, 'lastViewed', r.last_viewed
    ) ORDER BY r.position NULLS LAST, r.marks DESC NULLS LAST, r.name)
    FROM public.exam_results r WHERE r.set_id = p_id
  ), '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_set_rows(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_set_rows(TEXT, UUID) TO anon, authenticated;

-- Make a new list (p_id NULL) or replace the rows of an existing one (the link stays the same).
-- Result IDs: a row's own ID if the sheet has one; on Replace, the ID that name already had;
-- otherwise a new one. Empty positions are filled by Marks (highest = 1, equal marks share a position).
-- Answers { id, code } or { error: NO_ACCESS | INVALID_INPUT | NOT_FOUND }.
CREATE OR REPLACE FUNCTION public.app_exam_set_save(p_session TEXT, p_id UUID, p_title TEXT, p_rows JSONB)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_user public.users;
  v_title TEXT := btrim(regexp_replace(COALESCE(p_title, ''), '\s+', ' ', 'g'));
  v_rows JSONB;
  v_id UUID := p_id;
  v_code TEXT;
  v_abc CONSTANT TEXT := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  v_old JSONB := '{}'::jsonb;
  x JSONB;
  v_aid TEXT;
BEGIN
  v_user := public._monthly_cost_admin(p_session);
  IF v_user.id IS NULL THEN RETURN jsonb_build_object('error', 'NO_ACCESS'); END IF;
  v_rows := public._exam_clean_rows(p_rows);
  IF v_rows IS NULL OR length(v_title) NOT BETWEEN 2 AND 150 THEN RETURN jsonb_build_object('error', 'INVALID_INPUT'); END IF;

  IF v_id IS NULL THEN
    LOOP
      -- 8 characters, no look-alikes (no 0/O, 1/I/L)
      SELECT string_agg(substr(v_abc, (get_byte(b.r, i) % 31) + 1, 1), '' ORDER BY i) INTO v_code
      FROM (SELECT gen_random_bytes(64) AS r) b, generate_series(0, 63) i
      WHERE get_byte(b.r, i) < 248;
      v_code := left(v_code, 8);
      CONTINUE WHEN length(v_code) < 8;
      BEGIN
        INSERT INTO public.exam_result_sets (title, code, created_by) VALUES (v_title, v_code, v_user.id) RETURNING id INTO v_id;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
      END;
    END LOOP;
  ELSE
    UPDATE public.exam_result_sets SET title = v_title, updated_at = now() WHERE id = v_id RETURNING code INTO v_code;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'NOT_FOUND'); END IF;
    SELECT COALESCE(jsonb_object_agg(k, a), '{}'::jsonb) INTO v_old
    FROM (SELECT DISTINCT ON (public._exam_norm(name)) public._exam_norm(name) AS k, access_id AS a
          FROM public.exam_results WHERE set_id = v_id AND access_id IS NOT NULL) o;
    DELETE FROM public.exam_results WHERE set_id = v_id;
  END IF;

  -- rows that bring their own ID first, so a kept or new ID never clashes with one
  FOR x IN SELECT e FROM jsonb_array_elements(v_rows) e ORDER BY (e->>'accessId') IS NULL LOOP
    v_aid := x->>'accessId';
    IF v_aid IS NULL THEN
      v_aid := v_old->>public._exam_norm(x->>'name');
      IF v_aid IS NOT NULL AND EXISTS (SELECT 1 FROM public.exam_results WHERE set_id = v_id AND public._exam_id_norm(access_id) = public._exam_id_norm(v_aid)) THEN
        v_aid := NULL;
      END IF;
      WHILE v_aid IS NULL OR EXISTS (SELECT 1 FROM public.exam_results WHERE set_id = v_id AND public._exam_id_norm(access_id) = public._exam_id_norm(v_aid)) LOOP
        v_aid := public._exam_new_id();
      END LOOP;
    ELSIF EXISTS (SELECT 1 FROM public.exam_results WHERE set_id = v_id AND public._exam_id_norm(access_id) = public._exam_id_norm(v_aid)) THEN
      RETURN jsonb_build_object('error', 'INVALID_INPUT');
    END IF;
    INSERT INTO public.exam_results (set_id, name, access_id, university, cgpa, marks, position)
    VALUES (v_id, x->>'name', v_aid, x->>'university', (x->>'cgpa')::NUMERIC, (x->>'marks')::NUMERIC, (x->>'position')::INT);
  END LOOP;

  -- no position given for anyone: rank by Marks
  IF NOT EXISTS (SELECT 1 FROM public.exam_results WHERE set_id = v_id AND position IS NOT NULL) THEN
    UPDATE public.exam_results r SET position = k.rk
    FROM (SELECT id, rank() OVER (ORDER BY marks DESC) AS rk FROM public.exam_results WHERE set_id = v_id AND marks IS NOT NULL) k
    WHERE r.id = k.id;
  END IF;

  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_set_save(TEXT, UUID, TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_set_save(TEXT, UUID, TEXT, JSONB) TO anon, authenticated;

-- open or close the link
CREATE OR REPLACE FUNCTION public.app_exam_set_open(p_session TEXT, p_id UUID, p_open BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  UPDATE public.exam_result_sets SET is_open = COALESCE(p_open, FALSE), updated_at = now() WHERE id = p_id;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_set_open(TEXT, UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_set_open(TEXT, UUID, BOOLEAN) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.app_exam_set_delete(p_session TEXT, p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF (public._monthly_cost_admin(p_session)).id IS NULL THEN RETURN 'NO_ACCESS'; END IF;
  DELETE FROM public.exam_result_sets WHERE id = p_id;
  RETURN 'OK';
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_set_delete(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_set_delete(TEXT, UUID) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- The public page (/result/CODE), no login
-- ----------------------------------------------------------------------------

-- the exam's title only; never names or marks
CREATE OR REPLACE FUNCTION public.app_exam_result_info(p_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.exam_result_sets%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.exam_result_sets WHERE code = public._exam_code(p_code);
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  IF NOT s.is_open THEN RETURN jsonb_build_object('state', 'CLOSED', 'title', s.title); END IF;
  RETURN jsonb_build_object('state', 'OPEN', 'title', s.title);
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_result_info(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_result_info(TEXT) TO anon, authenticated;

-- Result ID (name optional; the page sends only the ID) -> that one row.
-- Answers { state: FOUND, result, total } or { state: NOT_FOUND | INVALID | CLOSED | BUSY }.
CREATE OR REPLACE FUNCTION public.app_exam_result_check(p_code TEXT, p_name TEXT, p_access_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.exam_result_sets%ROWTYPE;
  r public.exam_results%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.exam_result_sets WHERE code = public._exam_code(p_code);
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'INVALID'); END IF;
  IF NOT s.is_open THEN RETURN jsonb_build_object('state', 'CLOSED'); END IF;

  -- too many wrong tries on this link in the last 10 minutes: someone is guessing
  IF (SELECT count(*) FROM public.exam_result_misses m WHERE m.set_id = s.id AND m.at > now() - interval '10 minutes') >= 150 THEN
    RETURN jsonb_build_object('state', 'BUSY');
  END IF;

  SELECT * INTO r FROM public.exam_results x
  WHERE x.set_id = s.id
    AND length(public._exam_id_norm(p_access_id)) >= 4
    AND public._exam_id_norm(x.access_id) = public._exam_id_norm(p_access_id)
    AND (btrim(COALESCE(p_name, '')) = '' OR public._exam_norm(x.name) = public._exam_norm(p_name))
  LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.exam_result_misses (set_id) VALUES (s.id);
    DELETE FROM public.exam_result_misses WHERE at < now() - interval '1 day';
    RETURN jsonb_build_object('state', 'NOT_FOUND');
  END IF;

  UPDATE public.exam_results SET views = views + 1, last_viewed = now() WHERE id = r.id;
  RETURN jsonb_build_object(
    'state', 'FOUND', 'title', s.title,
    'total', (SELECT count(*) FROM public.exam_results WHERE set_id = s.id),
    'result', jsonb_build_object('name', r.name, 'accessId', r.access_id, 'university', r.university, 'cgpa', r.cgpa, 'marks', r.marks, 'position', r.position)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.app_exam_result_check(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_exam_result_check(TEXT, TEXT, TEXT) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
