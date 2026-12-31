import React, { useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Search } from 'lucide-react';
import { BRAND } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { ExamResultRow } from '../../services/examResultService';
import './examResults.css';

/**
 * The page the exam result link opens (/result/CODE). No login.
 * The candidate types the Result ID from their email; the server answers with that one row. The full list never reaches the browser.
 */
type Info =
  | { state: 'LOADING' }
  | { state: 'INVALID' | 'ERROR' }
  | { state: 'CLOSED'; title: string }
  | { state: 'OPEN'; title: string };

type Found = { result: ExamResultRow; total: number };

const STATE_TEXT: Record<string, string> = {
  INVALID: 'This link is not valid. Please check that you copied the whole link.',
  CLOSED: 'Results are not available on this link any more. Please contact ACNABIN.',
  ERROR: 'Could not reach the server. Please check your connection and open the link again.'
};

const num = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(Number(v)));
const cgpaText = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : Number(v).toFixed(2));

export const PublicExamResult: React.FC<{ code: string }> = ({ code }) => {
  const [info, setInfo] = useState<Info>({ state: 'LOADING' });
  const [accessId, setAccessId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);

  useEffect(() => {
    let on = true;
    supabase.rpc('app_exam_result_info', { p_code: code }).then(({ data, error: e }) => {
      if (!on) return;
      setInfo(e || !data ? { state: 'ERROR' } : (data as Info));
    });
    return () => { on = false; };
  }, [code]);

  const check = async (ev?: React.FormEvent) => {
    ev?.preventDefault();
    if (accessId.replace(/[^A-Za-z0-9]/g, '').length < 4) return setError('Please enter the Result ID from your email, for example ACN-K7M2QX.');
    setError(null);
    setBusy(true);
    try {
      const { data, error: e } = await supabase.rpc('app_exam_result_check', {
        p_code: code, p_name: '', p_access_id: accessId.trim()
      });
      if (e || !data) throw e || new Error('no answer');
      const d = data as { state: string; result?: ExamResultRow; total?: number };
      if (d.state === 'FOUND' && d.result) setFound({ result: d.result, total: Number(d.total) || 0 });
      else if (d.state === 'NOT_FOUND') setError('No result matches this Result ID. Please copy it exactly as it is in your email, for example ACN-K7M2QX.');
      else if (d.state === 'BUSY') setError('Too many tries right now. Please wait a few minutes and try again.');
      else setInfo(d.state === 'CLOSED' ? { state: 'CLOSED', title: info.state === 'OPEN' ? info.title : '' } : { state: 'INVALID' });
    } catch {
      setError('Could not check. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const title = info.state === 'OPEN' || info.state === 'CLOSED' ? info.title : '';

  // the same card as the login page, on phones and computers
  const shell = (body: React.ReactNode) => (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-card-header">
          <div className="brand-logo-badge" style={{ width: 56, height: 56, fontSize: 20, margin: '0 auto 12px' }}>{BRAND.initials}</div>
          <h2 className="auth-card-title">{BRAND.name}</h2>
          <p className="auth-card-subtitle">{title || 'Exam Result'}</p>
        </div>
        {body}
      </div>
    </div>
  );

  if (info.state === 'LOADING') return shell(<div className="er-muted" style={{ textAlign: 'center' }}>Opening…</div>);
  if (info.state !== 'OPEN') return shell(<div className="auth-alert-error">{STATE_TEXT[info.state]}</div>);

  if (found) {
    const r = found.result;
    const hasUni = !!r.university;
    const hasCgpa = r.cgpa !== null && r.cgpa !== undefined && r.cgpa !== '';
    const line = (label: string, value: React.ReactNode, strong = false) => (
      <div className="er-line"><span>{label}</span><strong className={strong ? 'er-strong' : ''}>{value}</strong></div>
    );
    return shell(
      <>
        <div className="er-badge">
          <span className="er-badge-label">Position</span>
          <span className="er-badge-num">{num(r.position)}</span>
          {r.position != null && found.total > 0 && <span className="er-badge-of">out of {found.total}</span>}
        </div>
        <div className="er-lines">
          {line('Name', r.name, true)}
          {r.accessId && line('Result ID', <span className="er-mono">{r.accessId}</span>)}
          {hasUni && line('University', r.university)}
          {hasCgpa && line('CGPA', cgpaText(r.cgpa))}
          {line('Marks', num(r.marks), true)}
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => { setFound(null); setAccessId(''); }}>
          <ArrowLeft size={15} /> Check another Result ID
        </button>
      </>
    );
  }

  return shell(
    <>
      {error && <div className="auth-alert-error">{error}</div>}
      <form onSubmit={e => void check(e)} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div className="form-field">
          <label htmlFor="er-id">Result ID (from your email)</label>
          <div style={{ position: 'relative' }}>
            <input id="er-id" className="form-input" placeholder="e.g. ACN-K7M2QX" value={accessId} maxLength={24}
              autoCapitalize="characters" autoComplete="off" spellCheck={false} autoFocus
              style={{ paddingLeft: '36px' }} onChange={e => setAccessId(e.target.value)} />
            <KeyRound size={16} style={{ position: 'absolute', left: 10, top: 11, color: 'var(--ink-soft)' }} />
          </div>
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy} style={{ marginTop: '6px' }}>
          <Search size={16} /> {busy ? 'Checking…' : 'View Result'}
        </button>
      </form>
    </>
  );
};
