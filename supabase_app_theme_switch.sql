-- ============================================================================
-- APP THEME SWITCH: Admin turns staff theme choice ON/OFF for everyone.
-- Run once in Supabase Dashboard -> SQL Editor (after supabase_app_theme.sql).
-- OFF = everyone sees the firm theme; the Theme settings button is hidden.
-- Until Admin changes it, it is ON.
-- ============================================================================

-- Anyone may read it (login/signup screens use the theme too).
CREATE OR REPLACE FUNCTION public.app_theme_choice_get()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT COALESCE((SELECT value FROM public.app_flags WHERE key = 'theme_choice_enabled'), 'true') = 'true';
$$;

-- Admin only; returns OK / FORBIDDEN.
CREATE OR REPLACE FUNCTION public.app_theme_choice_set(p_session TEXT, p_enabled BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id
    WHERE s.token_hash = encode(digest(COALESCE(p_session, ''), 'sha256'), 'hex')
      AND s.expires_at > NOW() AND u.status = 'ACTIVE' AND u.role = 'ADMIN'
  ) THEN RETURN 'FORBIDDEN'; END IF;
  INSERT INTO public.app_flags (key, value) VALUES ('theme_choice_enabled', CASE WHEN p_enabled THEN 'true' ELSE 'false' END)
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  RETURN 'OK';
END;
$$;

REVOKE ALL ON FUNCTION public.app_theme_choice_get() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_theme_choice_set(TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.app_theme_choice_get() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.app_theme_choice_set(TEXT, BOOLEAN) TO anon, authenticated;
