import React, { useEffect, useState } from 'react';
import { CheckCircle2, Send } from 'lucide-react';
import { BRAND } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { amt, bdt, cleanAmount, monthName, withCommas } from './monthHelpers';
import './monthlyCost.css';

/**
 * The page the shared Monthly Cost link opens (/cost/CODE, or the older ?cost_link=...), for staff who left and have no account.
 * No login. People type their own details; nothing goes into the data until Admin approves it,
 * and the page can never read anything back.
 */
type FormInfo =
  | { state: 'LOADING' }
  | { state: 'INVALID' | 'CLOSED' | 'ERROR' }
  | { state: 'OPEN'; months: string[]; expiresAt: string };

interface Row { salary: string; conveyance: string; others: string; othersNote: string }
const emptyRow: Row = { salary: '', conveyance: '', others: '', othersNote: '' };

const CLOSED_TEXT: Record<string, string> = {
  INVALID: 'This link is not valid. Please check that you copied the whole link, or ask ACNABIN for a new one.',
  CLOSED: 'This link is closed. Please contact ACNABIN if you still need to send your details.',
  ERROR: 'Could not reach the server. Please check your connection and open the link again.'
};

export const PublicCostForm: React.FC<{ token: string }> = ({ token }) => {
  const [info, setInfo] = useState<FormInfo>({ state: 'LOADING' });
  const [name, setName] = useState('');
  const [empId, setEmpId] = useState('');
  const [designation, setDesignation] = useState('');
  const [contact, setContact] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let on = true;
    supabase.rpc('app_monthly_cost_form_get', { p_token: token }).then(({ data, error: e }) => {
      if (!on) return;
      setInfo(e || !data ? { state: 'ERROR' } : (data as FormInfo));
    });
    return () => { on = false; };
  }, [token]);

  const toggle = (m: string) => setPicked(ps => (ps.includes(m) ? ps.filter(x => x !== m) : [...ps, m].sort()));
  const rowOf = (m: string) => rows[m] || emptyRow;
  const set = (m: string, patch: Partial<Row>) => setRows(rs => ({ ...rs, [m]: { ...(rs[m] || emptyRow), ...patch } }));
  const noteMissing = (r: Row) => amt(r.others) > 0 && r.othersNote.trim() === '';

  const submit = async () => {
    if (name.trim().length < 2) return setError('Please enter your full name.');
    if (!picked.length) return setError('Pick the months you worked.');
    if (picked.some(m => rowOf(m).salary === '')) return setError('Enter Salary / Allowance for every month you picked (0 if none).');
    if (picked.some(m => noteMissing(rowOf(m)))) return setError('Say what each Others amount was for.');
    setError(null);
    setBusy(true);
    try {
      const { data, error: e } = await supabase.rpc('app_monthly_cost_form_submit', {
        p_token: token,
        p_name: name.trim(),
        p_emp_id: empId.trim(),
        p_designation: designation.trim(),
        p_contact: contact.trim(),
        p_rows: picked.map(m => {
          const r = rowOf(m);
          return { month: m, salary: amt(r.salary), conveyance: amt(r.conveyance), others: amt(r.others), othersNote: r.othersNote.trim() };
        })
      });
      if (e) throw e;
      if (data === 'OK') setDone(true);
      else if (data === 'DUPLICATE') setError('You have already sent your details and they are waiting for approval. Please contact ACNABIN to change them.');
      else if (data === 'INVALID_INPUT') setError('Please check your name and the amounts: numbers only, and a note for every Others amount.');
      else if (data === 'FULL') setError('This link cannot take more entries. Please contact ACNABIN.');
      else if (data === 'BUSY') setError('Many people are sending right now. Please wait a few minutes and press Send again.');
      else setInfo({ state: data === 'CLOSED' ? 'CLOSED' : 'INVALID' });
    } catch {
      setError('Could not send. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const header = (title: string) => (
    <div className="auth-card-header">
      <img src="/acnabin-logo.png" alt={BRAND.name} className="mc-public-logo" style={{ margin: '0 auto 12px' }} />
      <h2 className="auth-card-title">{title}</h2>
    </div>
  );

  if (info.state === 'LOADING') {
    return <div className="auth-shell mc-pc-shell"><div className="auth-card">{header('Monthly Cost')}<div className="loading-indicator">Opening the form…</div></div></div>;
  }
  if (done) {
    return (
      <div className="auth-shell mc-pc-shell"><div className="auth-card">
        {header('Thank you')}
        <div className="mc-msg ok"><CheckCircle2 size={15} />Your monthly cost has been sent to ACNABIN.</div>
        <p className="mc-muted-text" style={{ textAlign: 'center', margin: 0 }}>ACNABIN will check it. If something needs to change, please contact them.</p>
      </div></div>
    );
  }
  if (info.state !== 'OPEN') {
    return <div className="auth-shell mc-pc-shell"><div className="auth-card">{header('Monthly Cost')}<div className="auth-alert-error">{CLOSED_TEXT[info.state]}</div></div></div>;
  }

  const total = picked.reduce((t, m) => t + amt(rowOf(m).salary) + amt(rowOf(m).conveyance) + amt(rowOf(m).others), 0);

  return (
    <div className="mc-public">
      <div className="mc-public-head">
        <img src="/acnabin-logo.png" alt={BRAND.name} className="mc-public-logo" />
        <div>
          <h1>Monthly Cost</h1>
          <p>For staff who have left</p>
        </div>
      </div>

      <div className="filter-bar mc-bar mc-public-fields">
        <div className="form-field">
          <label htmlFor="pc-name">Full name *</label>
          <input id="pc-name" className="form-input" value={name} maxLength={120} onChange={e => setName(e.target.value)} autoComplete="name" />
        </div>
        <div className="form-field">
          <label htmlFor="pc-id">EMP / STD ID (if you know it)</label>
          <input id="pc-id" className="form-input" value={empId} maxLength={20} placeholder="e.g. STD-001234" onChange={e => setEmpId(e.target.value)} />
        </div>
        <div className="form-field">
          <label htmlFor="pc-desig">Designation</label>
          <input id="pc-desig" className="form-input" value={designation} maxLength={60} placeholder="e.g. Student" onChange={e => setDesignation(e.target.value)} />
        </div>
        <div className="form-field">
          <label htmlFor="pc-contact">Mobile or email</label>
          <input id="pc-contact" className="form-input" value={contact} maxLength={120} placeholder="So we can reach you" onChange={e => setContact(e.target.value)} />
        </div>
      </div>

      <div className="filter-bar mc-bar">
        <div className="form-field" style={{ flex: 1 }}>
          <label>Months you worked *</label>
          <div className="mc-month-chips">
            {info.months.map(m => (
              <button type="button" key={m} className={`mc-month-chip ${picked.includes(m) ? 'on' : ''}`} onClick={() => toggle(m)}>
                {monthName(m, true)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <details className="mc-pc-help-toggle">
        <summary>What goes in each box?</summary>
      </details>
      <dl className="mc-help-grid mc-public-help">
        <div><dt>Salary / Allowance</dt><dd>Your monthly salary or allowance, as paid for that month.</dd></div>
        <div><dt>Conveyance</dt><dd>The fixed monthly conveyance or transport allowance.</dd></div>
        <div><dt>Others</dt><dd>Anything else paid to you for that month: mobile bill, overtime food, field allowance, bonus. Say what it was for. Leave empty if nothing.</dd></div>
        <div><dt>Amounts</dt><dd>In Taka (BDT), numbers only.</dd></div>
      </dl>

      {/* phones: one card per month (the table below is for wider screens) */}
      {picked.length > 0 && (
        <div className="mc-pc-cards">
          {picked.map(m => {
            const r = rowOf(m);
            const t = amt(r.salary) + amt(r.conveyance) + amt(r.others);
            const field = (k: 'salary' | 'conveyance' | 'others', label: string, hint?: string) => (
              <label className="mc-pc-field">
                <span>{label}{hint && <em>{hint}</em>}</span>
                <input
                  className="form-input mc-pc-amt"
                  inputMode="numeric"
                  enterKeyHint="next"
                  placeholder="0"
                  value={withCommas(r[k])}
                  onChange={e => set(m, { [k]: cleanAmount(e.target.value) })}
                  aria-label={`${k} ${monthName(m)} (phone)`}
                />
              </label>
            );
            return (
              <section key={m} className="mc-pc-card">
                <header>
                  <strong>{monthName(m)}</strong>
                  <span className="mc-money">{t ? bdt(t) : '৳ 0'}</span>
                </header>
                {field('salary', 'Salary / Allowance', '*')}
                {field('conveyance', 'Conveyance')}
                {field('others', 'Others', ' (if any)')}
                {amt(r.others) > 0 && (
                  <label className="mc-pc-field">
                    <span>What was Others for?<em>*</em></span>
                    <input
                      className={`form-input mc-pc-text ${noteMissing(r) ? 'invalid' : ''}`}
                      value={r.othersNote}
                      maxLength={200}
                      placeholder="e.g. mobile bill"
                      onChange={e => set(m, { othersNote: e.target.value })}
                      aria-label={`Others note ${monthName(m)} (phone)`}
                    />
                  </label>
                )}
              </section>
            );
          })}
        </div>
      )}

      {picked.length > 0 && (
        <div className="table-card mc-pc-table">
          <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
            <span>YOUR MONTHLY COST</span>
          </div>
          <div className="table-responsive">
            <table className="data-table maroon-table mc-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Month</th>
                  <th style={{ textAlign: 'right' }}>Salary / Allowance</th>
                  <th style={{ textAlign: 'right' }}>Conveyance</th>
                  <th style={{ textAlign: 'right' }}>Others</th>
                  <th style={{ textAlign: 'left' }}>Others: what was it for?</th>
                  <th style={{ textAlign: 'right' }}>Total</th>
                </tr>
              </thead>
              <tbody>
                {picked.map(m => {
                  const r = rowOf(m);
                  const t = amt(r.salary) + amt(r.conveyance) + amt(r.others);
                  return (
                    <tr key={m}>
                      <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{monthName(m)}</td>
                      {(['salary', 'conveyance', 'others'] as const).map(k => (
                        <td key={k} style={{ textAlign: 'right' }}>
                          <input
                            className="form-input mc-amt"
                            inputMode="decimal"
                            placeholder="Enter amount"
                            value={withCommas(r[k])}
                            onChange={e => set(m, { [k]: cleanAmount(e.target.value) })}
                            aria-label={`${k} ${monthName(m)}`}
                          />
                        </td>
                      ))}
                      <td>
                        <input
                          className={`form-input mc-note ${noteMissing(r) ? 'invalid' : ''}`}
                          value={r.othersNote}
                          maxLength={200}
                          placeholder={amt(r.others) > 0 ? 'Required, e.g. mobile bill' : 'Only if Others has an amount'}
                          onChange={e => set(m, { othersNote: e.target.value })}
                          aria-label={`Others note ${monthName(m)}`}
                        />
                      </td>
                      <td className="mc-money mc-total">{t ? bdt(t) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="mc-foot">
                  <td colSpan={5}>Total</td>
                  <td className="mc-money mc-total">{bdt(total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

      <div className="mc-pc-submit">
        <span className="mc-muted-text mc-pc-note">ACNABIN checks every entry before it is used. Please check the numbers first.</span>
        {picked.length > 0 && <span className="mc-pc-sum">Total <strong>{bdt(total)}</strong></span>}
        <button type="button" className="btn btn-primary mc-pc-send" disabled={busy} onClick={() => void submit()}>
          <Send size={15} /> {busy ? 'Sending…' : 'Send to ACNABIN'}
        </button>
      </div>
    </div>
  );
};
