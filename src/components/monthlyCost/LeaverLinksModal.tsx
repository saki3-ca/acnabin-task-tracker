import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Link2, X } from 'lucide-react';
import { monthlyCostLinkUrl, monthlyCostService } from '../../services/monthlyCostService';
import { MonthlyCostLink } from '../../types';
import { fyMonths, isMonthOpen, monthName, nowMonth } from './monthHelpers';

const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

const STATE_LABEL: Record<MonthlyCostLink['state'], { text: string; cls: string }> = {
  OPEN: { text: 'Waiting', cls: 'dirty' },
  SUBMITTED: { text: 'Submitted', cls: 'ok' },
  EXPIRED: { text: 'Expired', cls: 'upcoming' },
  REVOKED: { text: 'Cancelled', cls: 'upcoming' }
};

/**
 * Admin, AD and above: make a link for someone who left and has no account.
 * The link works for one person, for the months picked here, once, until it expires.
 */
export const LeaverLinksModal: React.FC<{ fy: number; onClose: () => void; onChanged: () => void }> = ({ fy, onClose, onChanged }) => {
  const current = nowMonth();
  const openMonths = useMemo(() => fyMonths(fy).filter(m => isMonthOpen(m, current)), [fy, current]);
  const [empId, setEmpId] = useState('');
  const [name, setName] = useState('');
  const [designation, setDesignation] = useState('');
  const [months, setMonths] = useState<string[]>([]);
  const [days, setDays] = useState(14);
  const [lookupNote, setLookupNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ url: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [links, setLinks] = useState<MonthlyCostLink[]>([]);
  const [listError, setListError] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    try {
      setLinks(await monthlyCostService.listLinks());
      setListError(null);
    } catch (e: any) {
      setListError(e?.message || 'Could not load the links.');
    }
  }, []);
  useEffect(() => { void loadLinks(); }, [loadLinks]);

  const lookup = async () => {
    const id = empId.trim().toUpperCase();
    if (!id) return;
    setEmpId(id);
    try {
      const r = await monthlyCostService.lookupStaff(id);
      if (!r) return;
      if (r.hasAccount) setLookupNote('This person has an active account, so they can fill the tab themselves.');
      else if (r.name) setLookupNote('Found in the HR records.');
      else setLookupNote('Not in the HR records. Type the name yourself.');
      if (r.name && !name.trim()) setName(r.name);
      if (r.designation && !designation.trim()) setDesignation(r.designation);
    } catch {
      setLookupNote('');
    }
  };

  const toggleMonth = (m: string) => setMonths(ms => (ms.includes(m) ? ms.filter(x => x !== m) : [...ms, m].sort()));

  const create = async () => {
    setError(null);
    setBusy(true);
    try {
      const token = await monthlyCostService.createLink({ empId: empId.trim().toUpperCase(), name: name.trim(), designation: designation.trim(), months, days });
      setMade({ url: monthlyCostLinkUrl(token), name: name.trim() });
      setCopied(false);
      setEmpId(''); setName(''); setDesignation(''); setMonths([]); setLookupNote('');
      await loadLinks();
      onChanged();
    } catch (e: any) {
      setError(e?.message || 'Could not make the link.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (l: MonthlyCostLink) => {
    try {
      await monthlyCostService.revokeLink(l.id);
      await loadLinks();
    } catch (e: any) {
      setListError(e?.message || 'Could not cancel the link.');
    }
  };

  const copy = async () => {
    if (!made) return;
    try {
      await navigator.clipboard.writeText(made.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const canCreate = empId.trim() !== '' && name.trim() !== '' && months.length > 0 && !busy;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-dialog" style={{ maxWidth: 760 }} onClick={e => e.stopPropagation()} role="dialog" aria-label="Links for staff who left">
        <div className="modal-header">
          <h2>Links for staff who left</h2>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="modal-body">
          <p className="mc-muted-text" style={{ margin: 0 }}>
            For someone who left before they could use the portal. The link opens a page where only that person can enter the months you pick,
            with their Manpower salary filled in to start. It works once and stops working after the days you choose.
            Send it to them yourself, by email or WhatsApp. Anyone who has the link can open it, so send it only to that person.
          </p>

          {made && (
            <div className="mc-link-made">
              <strong>Link for {made.name}</strong>
              <div className="mc-link-row">
                <input className="form-input" readOnly value={made.url} onFocus={e => e.currentTarget.select()} aria-label="Link" />
                <button type="button" className="btn btn-primary btn-sm mc-inline-btn" onClick={() => void copy()}>
                  {copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                </button>
              </div>
              <span className="mc-muted-text">This is the only time the full link is shown. If it is lost, make a new one: the old one stops working.</span>
            </div>
          )}

          <div className="mc-link-form">
            <div className="form-field">
              <label htmlFor="mc-emp">EMP/STD ID</label>
              <input id="mc-emp" className="form-input" value={empId} placeholder="STD-001234" onChange={e => setEmpId(e.target.value)} onBlur={() => void lookup()} />
            </div>
            <div className="form-field">
              <label htmlFor="mc-name">Name</label>
              <input id="mc-name" className="form-input" value={name} maxLength={120} onChange={e => setName(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="mc-desig">Designation</label>
              <input id="mc-desig" className="form-input" value={designation} maxLength={60} onChange={e => setDesignation(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="mc-days">Link works for</label>
              <select id="mc-days" className="form-select" value={days} onChange={e => setDays(Number(e.target.value))}>
                {[3, 7, 14, 30].map(d => <option key={d} value={d}>{d} days</option>)}
              </select>
            </div>
          </div>
          {lookupNote && <span className="mc-muted-text">{lookupNote}</span>}

          <div className="form-field">
            <label>Months they worked (they fill only these)</label>
            <div className="mc-month-chips">
              {openMonths.map(m => (
                <button type="button" key={m} className={`mc-month-chip ${months.includes(m) ? 'on' : ''}`} onClick={() => toggleMonth(m)}>
                  {monthName(m, true)}
                </button>
              ))}
            </div>
          </div>

          {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-primary btn-sm mc-inline-btn" disabled={!canCreate} onClick={() => void create()}>
              <Link2 size={13} /> {busy ? 'Making…' : 'Make link'}
            </button>
          </div>

          <div className="form-field">
            <label>Links made</label>
            {listError && <div className="auth-alert-error" style={{ margin: 0 }}>{listError}</div>}
            {links.length === 0 ? (
              <span className="mc-muted-text">No links yet.</span>
            ) : (
              <div className="table-responsive">
                <table className="data-table maroon-table mc-table">
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'center' }}>EMP/STD</th>
                      <th style={{ textAlign: 'left' }}>Name</th>
                      <th style={{ textAlign: 'left' }}>Months</th>
                      <th style={{ textAlign: 'center' }}>Status</th>
                      <th style={{ width: 80 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {links.map(l => (
                      <tr key={l.id}>
                        <td className="mc-id-cell">{l.empId}</td>
                        <td style={{ fontWeight: 600 }}>{l.name}</td>
                        <td style={{ fontSize: 12, whiteSpace: 'normal', maxWidth: 220 }}>{l.months.map(m => monthName(m, true)).join(', ')}</td>
                        <td style={{ textAlign: 'center' }}>
                          <span className={`mc-chip ${STATE_LABEL[l.state].cls}`}>{STATE_LABEL[l.state].text}</span>
                          <div className="mc-note-under">
                            {l.state === 'OPEN' ? `until ${fmtDate(l.expiresAt)}` : l.state === 'SUBMITTED' ? fmtDate(l.submittedAt) : ''}
                          </div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {l.state === 'OPEN' && <button type="button" className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => void revoke(l)}>Cancel</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
