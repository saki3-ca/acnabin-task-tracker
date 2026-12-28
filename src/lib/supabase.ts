import { createClient } from '@supabase/supabase-js';

// Task Tracker V2 (moved 2026-12-28 after the old project was blocked).
// Set here on purpose: the old project's address is still saved in Vercel's
// VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY settings and would win otherwise.
const supabaseUrl = 'https://rfmrtkenvptymblvrghy.supabase.co';
const supabaseAnonKey = 'sb_publishable_LTLwFNr4bpSaEOS-TCHFFg_wrWlNyRC';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
