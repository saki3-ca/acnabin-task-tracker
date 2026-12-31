import React, { useEffect, useState } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { BRAND } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { ExamResultRow } from '../../services/examResultService';
import './examResults.css';

/**
 * The page the exam result link opens (/result/CODE). No login.
 * The applicant types their name, picks their university and types their CGPA; the server
 * answers with that one row only when all three match. The full list never reaches the browser.
 */
type Info =
  | { state: 'LOADING' }
  | { state: 'INVALID' | 'ERROR' }
  | { state: 'CLOSED'; title: string }
  | { state: 'OPEN'; title: string; universities: string[] };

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
  const [name, setName] = useState('');
  const [university, setUniversity] = useState('');
  const [cgpa, setCgpa] = useState('');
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
    if (name.trim().length < 2) return setError('Please enter your full name.');
    if (!university) return setError('Please pick your university.');
    const g = Number(cgpa);
    if (cgpa.trim() === '' || !Number.isFinite(g) || g < 0 || g > 5) return setError('Please enter your CGPA, for example 3.45.');
    setError(null);
    setBusy(true);
    try {
      const { data, error: e } = await supabase.rpc('app_exam_result_check', {
        p_code: code, p_name: name.trim(), p_university: university, p_cgpa: cgpa.trim()
      });
      if (e || !data) throw e || new Error('no answer');
      const d = data as { state: string; result?: ExamResultRow; total?: number };
      if (d.state === 'FOUND' && d.result) setFound({ result: d.result, total: Number(d.total) || 0 });
      else if (d.state === 'NOT_FOUND') setError('No result matches these details. Please type your name as you wrote it on the exam, check your university, and enter your CGPA with two decimals (for example 3.40).');
      else if (d.state === 'BUSY') setError('Too many tries right now. Please wait a few minutes and try again.');
      else setInfo(d.state === 'CLOSED' ? { state: 'CLOSED', title: info.state === 'OPEN' ? info.title : '' } : { state: 'INVALID' });
    } catch {
      setError('Could not check. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const title = info.state === 'OPEN' || info.state === 'CLOSED' ? info.title : 'Exam Result';

  const head = (
    <div className="er-head">
      <img src="/acnabin-logo.png" alt={BRAND.name} className="er-logo" />
      <div>
        <h1>{title || 'Exam Result'}</h1>
        <p>Recruitment exam result</p>
      </div>
    </div>
  );

  if (info.state === 'LOADING') {
    return <div className="er-page">{head}<div className="loading-indicator">Opening…</div></div>;
  }
  if (info.state !== 'OPEN') {
    return <div className="er-page">{head}<div className="auth-alert-error">{STATE_TEXT[info.state]}</div></div>;
  }

  if (found) {
    const r = found.result;
    return (
      <div className="er-page">
        {head}
        <div className="table-card">
          <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
            <span>YOUR RESULT</span>
          </div>
          {/* phones: one card */}
          <dl className="er-card">
            <div><dt>Name</dt><dd style={{ fontWeight: 700 }}>{r.name}</dd></div>
            <div><dt>University</dt><dd>{r.university}</dd></div>
            <div><dt>CGPA</dt><dd>{cgpaText(r.cgpa)}</dd></div>
            <div><dt>Marks</dt><dd style={{ fontWeight: 700 }}>{num(r.marks)}</dd></div>
            <div><dt>Position</dt><dd><span className="er-pos">{num(r.position)}</span>{r.position != null && found.total > 0 && <span className="er-of"> of {found.total}</span>}</dd></div>
          </dl>
          <div className="table-responsive er-table-wrap">
            <table className="data-table maroon-table er-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Name</th>
                  <th style={{ textAlign: 'left' }}>University</th>
                  <th style={{ textAlign: 'center' }}>CGPA</th>
                  <th style={{ textAlign: 'center' }}>Marks</th>
                  <th style={{ textAlign: 'center' }}>Position</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td data-label="Name" style={{ fontWeight: 700 }}>{r.name}</td>
                  <td data-label="University">{r.university}</td>
                  <td data-label="CGPA" style={{ textAlign: 'center' }}>{cgpaText(r.cgpa)}</td>
                  <td data-label="Marks" style={{ textAlign: 'center', fontWeight: 700 }}>{num(r.marks)}</td>
                  <td data-label="Position" style={{ textAlign: 'center' }}>
                    <span className="er-pos">{num(r.position)}</span>
                    {r.position != null && found.total > 0 && <span className="er-of"> of {found.total}</span>}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm er-back" onClick={() => { setFound(null); setCgpa(''); }}>
          <ArrowLeft size={14} /> Check another result
        </button>
      </div>
    );
  }

  return (
    <div className="er-page">
      {head}
      <form className="table-card er-form" onSubmit={e => void check(e)}>
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <span>VIEW YOUR RESULT</span>
        </div>
        <div className="er-form-body">
          <p className="er-muted">Enter your details exactly as you gave them for the exam. Only your own result is shown.</p>
          <div className="form-field">
            <label htmlFor="er-name">Full name *</label>
            <input id="er-name" className="form-input" value={name} maxLength={150} autoComplete="name" onChange={e => setName(e.target.value)} />
          </div>
          <div className="form-field">
            <label htmlFor="er-uni">University *</label>
            <select id="er-uni" className="form-select" value={university} onChange={e => setUniversity(e.target.value)}>
              <option value="">Pick your university</option>
              {info.universities.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="er-cgpa">CGPA *</label>
            <input id="er-cgpa" className="form-input" inputMode="decimal" placeholder="e.g. 3.45" value={cgpa} maxLength={5}
              onChange={e => setCgpa(e.target.value.replace(/[^0-9.]/g, ''))} />
          </div>
          {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}
          <button type="submit" className="btn btn-primary er-submit" disabled={busy}>
            <Search size={15} /> {busy ? 'Checking…' : 'View result'}
          </button>
        </div>
      </form>
    </div>
  );
};
