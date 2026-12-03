import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Link2, X } from 'lucide-react';
import { monthlyCostLinkUrl, monthlyCostService } from '../../services/monthlyCostService';
import { MonthlyCostForm, MonthlyCostRequest } from '../../types';
import { addMonths, bdt, fyLabel, fyStartOf, monthName, nowMonth } from './monthHelpers';
import './monthlyCost.css';

const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const rowTotal = (r: MonthlyCostRequest['rows'][number]) => Number(r.salary) + Number(r.conveyance) + Number(r.others);

/**
 * Admin Panel -> Monthly Cost Approvals.
 * One shared link for everyone who left (no account). What they send waits here; only approved
 * entries go into the Monthly Cost data, the review table and the Excel file.
 */
export const LeaverApprovals: React.FC = () => {
  const lastFy = fyStartOf(addMonths(nowMonth(), -1));
  const [forms, setForms] = useState<MonthlyCostForm[]>([]);
  const [requests, setRequests] = useState<MonthlyCostRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fy, setFy] = useState(lastFy);
  const [days, setDays] = useState(14);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');

  const load = useCallback(async () => {
    try {
      const d = await monthlyCostService.requests();
      setForms(d.forms);
      setRequests(d.requests);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load the entries.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const makeLink = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(monthlyCostLinkUrl(await monthlyCostService.createForm(fy, days)));
      setCopied(false);
      await load();
    } catch (e: any) {
      setError(e?.message || 'Could not make the link.');
    } finally {
      setBusy(false);
    }
  };

  const closeForm = async (id: string) => {
    if (!window.confirm('Close this link? People will no longer be able to send entries with it. Entries already sent stay here.')) return;
    try { await monthlyCostService.closeForm(id); await load(); } catch (e: any) { setError(e?.message || 'Could not close the link.'); }
  };

  const copy = async () => {
    if (!made) return;
    try { await navigator.clipboard.writeText(made); setCopied(true); } catch { setCopied(false); }
  };

  const counts = useMemo(() => ({
    PENDING: requests.filter(r => r.status === 'PENDING').length,
    APPROVED: requests.filter(r => r.status === 'APPROVED').length,
    REJECTED: requests.filter(r => r.status === 'REJECTED').length
  }), [requests]);
  const shown = requests.filter(r => r.status === view);
  const openForms = forms.filter(f => f.open);

  return (
    <div className="mc-approvals">
      {/* 1. The shared link */}
      <div className="table-card">
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Link2 size={16} /><span>SHARED LINK FOR STAFF WHO LEFT</span></div>
        </div>
        <div className="mc-approvals-body">
          <p className="mc-muted-text" style={{ margin: 0 }}>
            Send one link to everyone who left and has no account (WhatsApp group, email, anything). Each person types their own name,
            ID if they know it, and the months they worked. Nothing goes into the Monthly Cost data or the Excel file until you approve it below.
            Anyone who has the link can send an entry, so close it when you have what you need.
          </p>
          <div className="mc-link-controls">
            <div className="form-field">
              <label htmlFor="mc-fy">Year</label>
              <select id="mc-fy" className="form-select" value={fy} onChange={e => setFy(Number(e.target.value))}>
                {[lastFy, lastFy - 1].map(y => <option key={y} value={y}>{fyLabel(y)} (Jul {y} – Jun {y + 1})</option>)}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="mc-days">Link works for</label>
              <select id="mc-days" className="form-select" value={days} onChange={e => setDays(Number(e.target.value))}>
                {[3, 7, 14, 30, 60].map(d => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
            <button type="button" className="btn btn-primary btn-sm mc-inline-btn" disabled={busy} onClick={() => void makeLink()}>
              <Link2 size={13} /> {busy ? 'Making…' : 'Make link'}
            </button>
          </div>

          {made && (
            <div className="mc-link-made">
              <strong>Your link</strong>
              <div className="mc-link-row">
                <input className="form-input" readOnly value={made} onFocus={e => e.currentTarget.select()} aria-label="Link" />
                <button type="button" className="btn btn-primary btn-sm mc-inline-btn" onClick={() => void copy()}>
                  {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                </button>
              </div>
              <span className="mc-muted-text">This is the only time the full link is shown. If you lose it, make a new one.</span>
            </div>
          )}

          {/* only open links are listed; closed and expired ones stay in the database (their entries keep their history) */}
          {openForms.length > 0 && (
            <div className="mc-forms">
              {openForms.map(f => (
                <div key={f.id} className="mc-form-row">
                  <span className={`mc-chip ${f.open ? 'ok' : 'upcoming'}`}>{f.open ? 'Open' : f.closedAt ? 'Closed' : 'Expired'}</span>
                  <span><strong>{fyLabel(f.fyStart)}</strong> · made {fmtDate(f.createdAt)} · {f.open ? `until ${fmtDate(f.expiresAt)}` : f.closedAt ? `closed ${fmtDate(f.closedAt)}` : `ended ${fmtDate(f.expiresAt)}`}</span>
                  <span className="mc-muted-text">{f.entries} entr{f.entries === 1 ? 'y' : 'ies'}</span>
                  {f.open && <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px', marginLeft: 'auto' }} onClick={() => void closeForm(f.id)}>Close link</button>}
                </div>
              ))}
              {openForms.length > 1 && <span className="mc-muted-text">More than one link is open. Close the ones you no longer use.</span>}
            </div>
          )}
        </div>
      </div>

      {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

      {/* 2. Entries */}
      <div className="filter-bar mc-bar">
        <div className="segmented-control" style={{ height: 38 }}>
          {(['PENDING', 'APPROVED', 'REJECTED'] as const).map(s => (
            <button key={s} type="button" className={`segmented-btn ${view === s ? 'active' : ''}`} style={{ padding: '6px 12px', fontSize: 12 }} onClick={() => setView(s)}>
              {s === 'PENDING' ? 'Waiting for approval' : s === 'APPROVED' ? 'Approved' : 'Rejected'} ({counts[s]})
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="loading-indicator">Loading entries…</div>
      ) : shown.length === 0 ? (
        <div className="empty-state" style={{ padding: '32px 16px', textAlign: 'center' }}>
          {view === 'PENDING' ? 'Nothing is waiting for approval.' : 'Nothing here yet.'}
        </div>
      ) : (
        shown.map(r => <RequestCard key={r.id} r={r} onDone={load} />)
      )}
    </div>
  );
};

const RequestCard: React.FC<{ r: MonthlyCostRequest; onDone: () => Promise<void> | void }> = ({ r, onDone }) => {
  const [empId, setEmpId] = useState(r.empId);
  const [name, setName] = useState(r.name);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = r.status === 'PENDING';
  const total = r.rows.reduce((t, x) => t + rowTotal(x), 0);
  const rec = r.records;
  const mp = rec?.manpower;

  const decide = async (approve: boolean) => {
    if (!approve && !window.confirm(`Reject the entry from ${r.name}? Its months will not be used.`)) return;
    setBusy(true);
    setError(null);
    try {
      await monthlyCostService.review(r.id, approve, empId.trim(), name.trim(), note.trim());
      await onDone();
    } catch (e: any) {
      setError(e?.message || 'Could not save your decision.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="table-card mc-request">
      <div className="mc-request-head">
        <div>
          <strong className="mc-request-name">{r.name}</strong>
          {r.empId ? <span className="mc-id" style={{ marginLeft: 8 }}>{r.empId}</span> : <span className="mc-muted-text" style={{ marginLeft: 8 }}>no ID given</span>}
          {r.designation && <span className="mc-chip upcoming" style={{ marginLeft: 8 }}>{r.designation}</span>}
        </div>
        <span className="mc-muted-text">
          Sent {fmtDate(r.createdAt)}{r.contact ? ` · ${r.contact}` : ''}
          {!pending && ` · ${r.status === 'APPROVED' ? 'approved' : 'rejected'} ${fmtDate(r.reviewedAt)}${r.reviewedBy ? ` by ${r.reviewedBy}` : ''}`}
        </span>
      </div>

      {/* what our records say, to help check the entry */}
      {rec && (
        <div className="mc-records">
          {rec.hrName && <span>HR records: <strong>{rec.hrName}</strong></span>}
          {!rec.hrName && <span className="mc-warn-text"><AlertTriangle size={13} /> This ID is not in the HR records.</span>}
          {mp && <span>Manpower: <strong>{bdt(Number(mp.salary))}</strong> salary + <strong>{bdt(Number(mp.conveyance))}</strong> conveyance</span>}
          {rec.account === 'ACTIVE' && <span className="mc-warn-text"><AlertTriangle size={13} /> This person has an active account and can use the Monthly Cost tab.</span>}
        </div>
      )}

      <div className="table-responsive">
        <table className="data-table maroon-table mc-table">
          <thead>
            <tr>
              <th style={{ textAlign: 'left' }}>Month</th>
              <th style={{ textAlign: 'right' }}>Salary / Allowance</th>
              <th style={{ textAlign: 'right' }}>Conveyance</th>
              <th style={{ textAlign: 'right' }}>Others</th>
              <th style={{ textAlign: 'right' }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map(x => {
              const off = mp && Number(x.salary) !== Number(mp.salary);
              return (
                <tr key={x.month}>
                  <td style={{ fontWeight: 600 }}>{monthName(x.month)}</td>
                  <td className="mc-money" style={off ? { color: '#B45309' } : undefined} title={off ? 'Different from Manpower' : undefined}>{bdt(Number(x.salary))}</td>
                  <td className="mc-money">{bdt(Number(x.conveyance))}</td>
                  <td className="mc-money">{bdt(Number(x.others))}{x.othersNote && <div className="mc-note-under">{x.othersNote}</div>}</td>
                  <td className="mc-money mc-total">{bdt(rowTotal(x))}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="mc-foot"><td colSpan={4}>Total</td><td className="mc-money mc-total">{bdt(total)}</td></tr>
          </tfoot>
        </table>
      </div>

      {pending ? (
        <div className="mc-decide">
          <div className="form-field">
            <label>Save under staff ID</label>
            <input className="form-input" value={empId} maxLength={20} placeholder="Leave empty if unknown" onChange={e => setEmpId(e.target.value)} />
          </div>
          <div className="form-field">
            <label>Name</label>
            <input className="form-input" value={name} maxLength={120} onChange={e => setName(e.target.value)} />
          </div>
          <div className="form-field" style={{ flex: 2 }}>
            <label>Note (optional)</label>
            <input className="form-input" value={note} maxLength={300} placeholder="e.g. checked with HR" onChange={e => setNote(e.target.value)} />
          </div>
          <div className="mc-decide-btns">
            <button type="button" className="btn btn-secondary btn-sm mc-inline-btn" disabled={busy} onClick={() => void decide(false)}><X size={13} /> Reject</button>
            <button type="button" className="btn btn-primary btn-sm mc-inline-btn" disabled={busy} onClick={() => void decide(true)}><Check size={13} /> Approve</button>
          </div>
        </div>
      ) : (
        <div className="mc-decided">
          {r.status === 'APPROVED' && <span>Saved under <span className="mc-id">{r.approvedEmpId}</span></span>}
          {r.reviewNote && <span className="mc-muted-text">Note: {r.reviewNote}</span>}
        </div>
      )}
      {!empId.trim() && pending && <p className="mc-muted-text" style={{ margin: '0 16px 12px' }}>Without an ID the months are saved under a NO-ID code, so this person is still counted in the review and the Excel file.</p>}
      {error && <div className="auth-alert-error" style={{ margin: '0 16px 12px' }}>{error}</div>}
    </div>
  );
};
