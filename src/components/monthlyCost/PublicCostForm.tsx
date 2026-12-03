import React, { useEffect, useState } from 'react';
import { CheckCircle2, Send } from 'lucide-react';
import { BRAND } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { amt, bdt, cleanAmount, monthName, withCommas } from './monthHelpers';
import './monthlyCost.css';

/**
 * The page a Monthly Cost link opens (?cost_link=...), for someone who left and has no account.
 * No login: the database checks the link's secret, and only lets this person fill the months on the link, once.
 */
type LinkInfo =
  | { state: 'LOADING' }
  | { state: 'INVALID' | 'EXPIRED' | 'REVOKED' | 'ERROR' }
  | { state: 'SUBMITTED'; name?: string }
  | {
      state: 'OPEN';
      empId: string;
      name: string;
      designation: string;
      months: string[];
      expiresAt: string;
      defaults: { salary: number; conveyance: number } | null;
    };

interface Row { salary: string; conveyance: string; others: string; othersNote: string }

const CLOSED_TEXT: Record<string, string> = {
  INVALID: 'This link is not valid. Please check that you copied the whole link, or ask ACNABIN for a new one.',
  EXPIRED: 'This link has expired. Please ask ACNABIN for a new one.',
  REVOKED: 'This link was cancelled. Please ask ACNABIN for a new one if you still need to send your details.',
  ERROR: 'Could not reach the server. Please check your connection and open the link again.'
};

export const PublicCostForm: React.FC<{ token: string }> = ({ token }) => {
  const [info, setInfo] = useState<LinkInfo>({ state: 'LOADING' });
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let on = true;
    supabase.rpc('app_monthly_cost_link_get', { p_token: token }).then(({ data, error: e }) => {
      if (!on) return;
      if (e || !data) return setInfo({ state: 'ERROR' });
      const d = data as LinkInfo;
      setInfo(d);
      if (d.state === 'OPEN') {
        const s = d.defaults ? String(d.defaults.salary || 0) : '';
        const c = d.defaults ? String(d.defaults.conveyance || 0) : '';
        setRows(Object.fromEntries(d.months.map(m => [m, { salary: s, conveyance: c, others: '', othersNote: '' }])));
      }
    });
    return () => { on = false; };
  }, [token]);

  const set = (m: string, patch: Partial<Row>) => setRows(rs => ({ ...rs, [m]: { ...rs[m], ...patch } }));
  const noteMissing = (r: Row) => amt(r.others) > 0 && r.othersNote.trim() === '';

  const submit = async () => {
    if (info.state !== 'OPEN') return;
    const list = info.months.map(m => ({ m, r: rows[m] }));
    if (list.some(({ r }) => r.salary === '')) return setError('Enter Salary / Allowance for every month (0 if none).');
    if (list.some(({ r }) => noteMissing(r))) return setError('Say what each Others amount was for.');
    setError(null);
    setBusy(true);
    try {
      const { data, error: e } = await supabase.rpc('app_monthly_cost_link_submit', {
        p_token: token,
        p_rows: list.map(({ m, r }) => ({ month: m, salary: amt(r.salary), conveyance: amt(r.conveyance), others: amt(r.others), othersNote: r.othersNote.trim() }))
      });
      if (e) throw e;
      if (data === 'OK') setDone(true);
      else if (data === 'INVALID_INPUT') setError('Please check the amounts: numbers only, and a note for every Others amount.');
      else setInfo({ state: (data as 'INVALID' | 'EXPIRED' | 'REVOKED') || 'INVALID' });
    } catch {
      setError('Could not send. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const header = (title: string, sub?: string) => (
    <div className="auth-card-header">
      <div className="brand-logo-badge" style={{ width: 56, height: 56, fontSize: 20, margin: '0 auto 12px' }}>{BRAND.initials}</div>
      <h2 className="auth-card-title">{title}</h2>
      <p className="auth-card-subtitle">{sub || BRAND.name}</p>
    </div>
  );

  if (info.state === 'LOADING') {
    return <div className="auth-shell"><div className="auth-card">{header('Monthly Cost')}<div className="loading-indicator">Opening your link…</div></div></div>;
  }
  if (done || info.state === 'SUBMITTED') {
    return (
      <div className="auth-shell"><div className="auth-card">
        {header('Thank you', BRAND.name)}
        <div className="mc-msg ok"><CheckCircle2 size={15} />{done ? 'Your monthly cost has been sent to ACNABIN.' : 'This link has already been used, so your details are with ACNABIN.'}</div>
        <p className="mc-muted-text" style={{ textAlign: 'center', margin: 0 }}>If something needs to change, please contact ACNABIN.</p>
      </div></div>
    );
  }
  if (info.state !== 'OPEN') {
    return <div className="auth-shell"><div className="auth-card">{header('Monthly Cost')}<div className="auth-alert-error">{CLOSED_TEXT[info.state]}</div></div></div>;
  }

  const total = info.months.reduce((t, m) => t + amt(rows[m]?.salary || '') + amt(rows[m]?.conveyance || '') + amt(rows[m]?.others || ''), 0);

  return (
    <div className="mc-public">
      <div className="mc-public-head">
        <div className="brand-logo-badge" style={{ width: 44, height: 44, fontSize: 16 }}>{BRAND.initials}</div>
        <div>
          <h1>Monthly Cost</h1>
          <p>{BRAND.name}</p>
        </div>
      </div>

      <div className="filter-bar mc-bar">
        <div className="mc-who">
          <span className="mc-id">{info.empId}</span>
          <strong>{info.name}</strong>
          {info.designation && <span className="mc-chip upcoming">{info.designation}</span>}
        </div>
        <span className="mc-muted-text">This link is only for you and works once, until {new Date(info.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.</span>
      </div>

      <dl className="mc-help-grid mc-public-help">
        <div><dt>Salary / Allowance</dt><dd>Your monthly salary or allowance, as paid for that month. We filled in what our records show: please correct it if it is wrong.</dd></div>
        <div><dt>Conveyance</dt><dd>The fixed monthly conveyance or transport allowance.</dd></div>
        <div><dt>Others</dt><dd>Anything else paid to you for that month: mobile bill, overtime food, field allowance, bonus. Say what it was for. Leave empty if nothing.</dd></div>
        <div><dt>Amounts</dt><dd>In Taka (BDT), numbers only.</dd></div>
      </dl>

      {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

      <div className="table-card">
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
              {info.months.map(m => {
                const r = rows[m] || { salary: '', conveyance: '', others: '', othersNote: '' };
                const t = amt(r.salary) + amt(r.conveyance) + amt(r.others);
                return (
                  <tr key={m}>
                    <td style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{monthName(m)}</td>
                    {(['salary', 'conveyance', 'others'] as const).map(k => (
                      <td key={k} style={{ textAlign: 'right' }}>
                        <input
                          className={`form-input mc-amt ${k === 'salary' && r.salary === '' ? 'invalid' : ''}`}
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

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, alignItems: 'center' }}>
        <span className="mc-muted-text">You can send this only once, so please check the numbers first.</span>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Send size={15} /> {busy ? 'Sending…' : 'Send to ACNABIN'}
        </button>
      </div>
    </div>
  );
};
