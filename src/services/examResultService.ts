import { supabase } from '../lib/supabase';

/** One applicant's row. */
export interface ExamResultRow {
  name: string;
  /** the candidate's Result ID (e.g. ACN-K7M2QX); made by the server when empty */
  accessId?: string | null;
  university?: string | null;
  cgpa?: number | string | null;
  marks: number | string | null;
  position: number | string | null;
  views?: number;
  lastViewed?: string | null;
}

/** One result list with its link. */
export interface ExamResultSet {
  id: string;
  title: string;
  code: string;
  open: boolean;
  createdAt: string;
  updatedAt: string;
  rows: number;
  viewed: number;
}

const SESSION_STORAGE_KEY = 'acnabin_session';
const sessionToken = (): string => {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || 'null');
    if (s?.token) return s.token;
  } catch { }
  throw new Error('Please log out and log in again.');
};

const fail = (err: any, what: string): never => {
  const msg = String(err?.message || '');
  if (err?.code === 'PGRST202' || /could not find the function/i.test(msg)) {
    throw new Error(`${what}: the Exam Results database update has not been run yet (supabase_exam_results.sql).`);
  }
  throw new Error(`${what}.${msg ? ` (${msg})` : ''}`);
};

/** Admin Panel > Exam Results. Every call is checked on the server (Admin only). */
export const examResultService = {
  async sets(): Promise<ExamResultSet[]> {
    const { data, error } = await supabase.rpc('app_exam_sets', { p_session: sessionToken() });
    if (error) fail(error, 'Could not load the result lists');
    if (data === null) throw new Error('Only Admin can see exam results, or your login has expired.');
    return data as ExamResultSet[];
  },

  async rows(id: string): Promise<ExamResultRow[]> {
    const { data, error } = await supabase.rpc('app_exam_set_rows', { p_session: sessionToken(), p_id: id });
    if (error) fail(error, 'Could not load the results');
    if (data === null) throw new Error('Only Admin can see exam results, or your login has expired.');
    return data as ExamResultRow[];
  },

  /** New list (id null) or replace the rows of an existing one; the link stays the same. */
  async save(id: string | null, title: string, rows: ExamResultRow[]): Promise<{ id: string; code: string }> {
    const { data, error } = await supabase.rpc('app_exam_set_save', { p_session: sessionToken(), p_id: id, p_title: title, p_rows: rows });
    if (error) fail(error, 'Could not save the results');
    const res = (data || {}) as { id?: string; code?: string; error?: string };
    if (res.error === 'NO_ACCESS') throw new Error('Only Admin can do this, or your login has expired.');
    if (res.error === 'NOT_FOUND') throw new Error('That result list was deleted. Please reload.');
    if (res.error || !res.id || !res.code) throw new Error('Please check the title and every row: each needs a name, and Result IDs must not repeat.');
    return { id: res.id, code: res.code };
  },

  async setOpen(id: string, open: boolean): Promise<void> {
    const { data, error } = await supabase.rpc('app_exam_set_open', { p_session: sessionToken(), p_id: id, p_open: open });
    if (error) fail(error, 'Could not change the link');
    if (data !== 'OK') throw new Error('Only Admin can do this, or your login has expired.');
  },

  async remove(id: string): Promise<void> {
    const { data, error } = await supabase.rpc('app_exam_set_delete', { p_session: sessionToken(), p_id: id });
    if (error) fail(error, 'Could not delete the list');
    if (data !== 'OK') throw new Error('Only Admin can do this, or your login has expired.');
  }
};

/** The address to send applicants: the portal with /result/CODE. */
export const examResultLinkUrl = (code: string): string => `${window.location.origin}/result/${code}`;
