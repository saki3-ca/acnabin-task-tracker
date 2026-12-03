import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Info, Save, Search, Wand2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { canViewManpower } from '../../lib/permissions';
import { monthlyCostService } from '../../services/monthlyCostService';
import { MonthlyCostPerson, MonthlyCostRow } from '../../types';
import { exportMonthlyCostWorkbook } from './monthlyCostExcel';
import './monthlyCost.css';

// ---------------------------------------------------------------------------
// Months and money helpers. The financial year runs July to June (Bangladesh FY).
// ---------------------------------------------------------------------------
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const nowMonth = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
/** The July that starts the financial year a month belongs to. */
export const fyStartOf = (ym: string): number => {
  const [y, m] = ym.split('-').map(Number);
  return m >= 7 ? y : y - 1;
};
/** July of fyStart .. June of fyStart + 1 */
export const fyMonths = (fyStart: number): string[] =>
  Array.from({ length: 12 }, (_, i) => {
    const m = ((6 + i) % 12) + 1;
    const y = m >= 7 ? fyStart : fyStart + 1;
    return `${y}-${String(m).padStart(2, '0')}`;
  });
export const fyLabel = (fyStart: number) => `FY ${fyStart}-${String(fyStart + 1).slice(2)}`;
export const monthName = (ym: string, short = false): string => {
  const [y, m] = ym.split('-').map(Number);
  const n = MONTH_NAMES[m - 1] || '';
  return `${short ? n.slice(0, 3) : n} ${y}`;
};
export const bdt = (n: number) => `৳ ${Math.round(n).toLocaleString('en-US')}`;
const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Only digits and one decimal point (2 places): letters, commas and "Tk" can never be typed in. */
const cleanAmount = (s: string): string => {
  const raw = s.replace(/[^0-9.]/g, '');
  const [int, ...rest] = raw.split('.');
  const intPart = int.replace(/^0+(?=\d)/, '').slice(0, 8);
  return rest.length ? `${intPart}.${rest.join('').slice(0, 2)}` : intPart;
};
const withCommas = (s: string): string => {
  if (!s) return '';
  const [int, dec] = s.split('.');
  const g = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return dec === undefined ? g : `${g}.${dec}`;
};
const amt = (s: string) => (s === '' ? 0 : Number(s) || 0);

interface Draft {
  salary: string;
  conveyance: string;
  others: string;
  othersNote: string;
}
const emptyDraft: Draft = { salary: '', conveyance: '', others: '', othersNote: '' };
const toDraft = (r?: MonthlyCostRow): Draft =>
  r ? { salary: r.salary ? String(r.salary) : '0', conveyance: r.conveyance ? String(r.conveyance) : '0', others: r.others ? String(r.others) : '', othersNote: r.othersNote || '' } : emptyDraft;
const sameDraft = (a: Draft, b: Draft) =>
  amt(a.salary) === amt(b.salary) && amt(a.conveyance) === amt(b.conveyance) && amt(a.others) === amt(b.others) && a.othersNote.trim() === b.othersNote.trim();
const isBlank = (d: Draft) => d.salary === '' && d.conveyance === '' && d.others === '' && d.othersNote === '';

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------
export const MonthlyCostView: React.FC = () => {
  const { currentUser } = useAuth();
  const canReview = canViewManpower(currentUser);
  const isAdmin = currentUser?.role === 'ADMIN';
  // Admin has no salary of their own, so they land on the review
  const [view, setView] = useState<'mine' | 'all'>(isAdmin ? 'all' : 'mine');
  const thisFy = fyStartOf(nowMonth());
  const [fy, setFy] = useState(thisFy);
  const fyChoices = [thisFy, thisFy - 1];

  if (!currentUser) return null;

  return (
    <div className="tab-pane mc-pane">
      <div className="mc-head">
        <div>
          <h2 className="mc-title">Monthly Cost</h2>
          <p className="mc-sub">
            {view === 'mine'
              ? 'Enter what the firm paid you each month. This replaces the Google Form, so you only fill it here.'
              : 'Everyone’s monthly cost, including who has not submitted yet.'}
          </p>
        </div>
        <div className="mc-head-controls">
          {canReview && !isAdmin && (
            <div className="mc-seg" role="tablist">
              <button type="button" className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>My Monthly Cost</button>
              <button type="button" className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>All Submissions</button>
            </div>
          )}
          <select className="form-select mc-fy" value={fy} onChange={e => setFy(Number(e.target.value))} aria-label="Financial year">
            {fyChoices.map(y => (
              <option key={y} value={y}>{fyLabel(y)} (Jul {y} – Jun {y + 1})</option>
            ))}
          </select>
        </div>
      </div>

      {view === 'mine' ? <MyMonthlyCost fy={fy} /> : <AllSubmissions fy={fy} />}
    </div>
  );
};

// ---------------------------------------------------------------------------
// My own months
// ---------------------------------------------------------------------------
const MyMonthlyCost: React.FC<{ fy: number }> = ({ fy }) => {
  const { currentUser } = useAuth();
  const months = useMemo(() => fyMonths(fy), [fy]);
  const current = nowMonth();
  const [saved, setSaved] = useState<Record<string, MonthlyCostRow>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [defaults, setDefaults] = useState<{ salary: number; conveyance: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showHelp, setShowHelp] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg(null);
    try {
      const data = await monthlyCostService.mine(fy);
      const map: Record<string, MonthlyCostRow> = {};
      data.rows.forEach(r => { map[r.month] = r; });
      setSaved(map);
      setDefaults(data.defaults);
      setDrafts(Object.fromEntries(fyMonths(fy).map(m => [m, toDraft(map[m])])));
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Could not load your monthly cost.' });
    } finally {
      setLoading(false);
    }
  }, [fy]);
  useEffect(() => { void load(); }, [load]);

  const open = (m: string) => m <= current;
  const draftOf = (m: string) => drafts[m] || emptyDraft;
  const changed = months.filter(m => open(m) && !isBlank(draftOf(m)) && !sameDraft(draftOf(m), toDraft(saved[m])));
  const noteMissing = (d: Draft) => amt(d.others) > 0 && d.othersNote.trim() === '';
  const missingSalary = (d: Draft) => d.salary === '';
  const problems = changed.filter(m => noteMissing(draftOf(m)) || missingSalary(draftOf(m)));
  const emptyOpen = months.filter(m => open(m) && !saved[m] && isBlank(draftOf(m)));

  const set = (m: string, patch: Partial<Draft>) => setDrafts(ds => ({ ...ds, [m]: { ...(ds[m] || emptyDraft), ...patch } }));

  const fillFromManpower = () => {
    if (!defaults) return;
    setDrafts(ds => {
      const next = { ...ds };
      emptyOpen.forEach(m => { next[m] = { ...emptyDraft, salary: String(defaults.salary || 0), conveyance: String(defaults.conveyance || 0) }; });
      return next;
    });
  };

  const saveAll = async () => {
    if (!changed.length || problems.length) return;
    setSaving(true);
    setMsg(null);
    try {
      await monthlyCostService.save(changed.map(m => {
        const d = draftOf(m);
        return { month: m, salary: amt(d.salary), conveyance: amt(d.conveyance), others: amt(d.others), othersNote: d.othersNote.trim() };
      }));
      await load();
      setMsg({ ok: true, text: `Saved ${changed.length} month${changed.length === 1 ? '' : 's'}. Thank you.` });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Could not save.' });
    } finally {
      setSaving(false);
    }
  };

  const totals = months.reduce(
    (t, m) => {
      const d = draftOf(m);
      if (!open(m) || isBlank(d)) return t;
      return { salary: t.salary + amt(d.salary), conveyance: t.conveyance + amt(d.conveyance), others: t.others + amt(d.others) };
    },
    { salary: 0, conveyance: 0, others: 0 }
  );
  const submittedCount = months.filter(m => saved[m]).length;
  const openCount = months.filter(open).length;

  if (!currentUser) return null;

  return (
    <>
      {/* Who is submitting: taken from the login, never typed */}
      <div className="mc-identity">
        <div><span>Name</span><strong>{currentUser.name}</strong></div>
        <div><span>Staff ID</span><strong>{currentUser.empId}</strong></div>
        <div><span>Designation</span><strong>{currentUser.designation}</strong></div>
        <div><span>Submitted</span><strong>{submittedCount} of {openCount} months</strong></div>
        <p className="mc-identity-note">Taken from your login, so you do not need to type your ID.</p>
      </div>

      <div className="mc-help">
        <button type="button" className="mc-help-toggle" onClick={() => setShowHelp(s => !s)}>
          <Info size={15} /> What goes in each column? {showHelp ? '▴' : '▾'}
        </button>
        {showHelp && (
          <dl className="mc-help-grid">
            <div><dt>Salary / Allowance</dt><dd>Your monthly salary (employees) or monthly allowance (students and trainees), as paid for that month.</dd></div>
            <div><dt>Conveyance</dt><dd>The fixed monthly conveyance or transport allowance the firm pays you.</dd></div>
            <div><dt>Others</dt><dd>Anything else the firm paid you for that month: mobile bill, overtime or late-night food, out-of-station (field) allowance, festival bonus, reimbursed travel. Write what it was for in the note. Leave it empty if there was nothing.</dd></div>
            <div><dt>Amounts</dt><dd>In Taka (BDT), numbers only. Commas are added for you.</dd></div>
          </dl>
        )}
      </div>

      {msg && <div className={msg.ok ? 'mc-msg ok' : 'mc-msg err'}>{msg.ok && <CheckCircle2 size={15} />}{msg.text}</div>}

      <div className="table-card mc-card">
        <div className="mc-card-bar">
          <strong>{fyLabel(fy)}</strong>
          <div className="mc-card-actions">
            {defaults && emptyOpen.length > 0 && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={fillFromManpower} title="Puts your Manpower salary and conveyance into the months you have not filled">
                <Wand2 size={14} /> Fill {emptyOpen.length} empty month{emptyOpen.length === 1 ? '' : 's'} from Manpower ({bdt(defaults.salary)} + {bdt(defaults.conveyance)})
              </button>
            )}
            <button type="button" className="btn btn-primary btn-sm" disabled={!changed.length || problems.length > 0 || saving} onClick={() => void saveAll()}>
              <Save size={14} /> {saving ? 'Saving…' : changed.length ? `Save ${changed.length} month${changed.length === 1 ? '' : 's'}` : 'Saved'}
            </button>
          </div>
        </div>
        <div className="table-responsive">
          <table className="data-table teal-table mc-table">
            <thead>
              <tr>
                <th>Month</th>
                <th className="num">Salary / Allowance (৳)</th>
                <th className="num">Conveyance (৳)</th>
                <th className="num">Others (৳)</th>
                <th>Others: what was it for?</th>
                <th className="num">Total (৳)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="mc-empty">Loading…</td></tr>
              ) : months.map(m => {
                const d = draftOf(m);
                const isOpen = open(m);
                const s = saved[m];
                const dirty = isOpen && !isBlank(d) && !sameDraft(d, toDraft(s));
                const total = amt(d.salary) + amt(d.conveyance) + amt(d.others);
                if (!isOpen) {
                  return (
                    <tr key={m} className="mc-future">
                      <td>{monthName(m)}</td>
                      <td colSpan={5} className="mc-muted">Opens on 1 {monthName(m)}</td>
                      <td><span className="mc-chip upcoming">Upcoming</span></td>
                    </tr>
                  );
                }
                return (
                  <tr key={m} className={dirty ? 'mc-dirty' : ''}>
                    <td className="mc-month">{monthName(m)}{m === current && <span className="mc-now">this month</span>}</td>
                    <td className="num"><AmountInput value={d.salary} onChange={v => set(m, { salary: v })} invalid={dirty && missingSalary(d)} label={`Salary ${monthName(m)}`} /></td>
                    <td className="num"><AmountInput value={d.conveyance} onChange={v => set(m, { conveyance: v })} label={`Conveyance ${monthName(m)}`} /></td>
                    <td className="num"><AmountInput value={d.others} onChange={v => set(m, { others: v })} label={`Others ${monthName(m)}`} /></td>
                    <td>
                      <input
                        className={`form-input mc-note ${noteMissing(d) ? 'invalid' : ''}`}
                        value={d.othersNote}
                        maxLength={200}
                        placeholder={amt(d.others) > 0 ? 'Required, e.g. mobile bill' : 'Only if Others has an amount'}
                        onChange={e => set(m, { othersNote: e.target.value })}
                        aria-label={`Others note ${monthName(m)}`}
                      />
                    </td>
                    <td className="num mc-total">{total ? withCommas(String(Math.round(total * 100) / 100)) : '—'}</td>
                    <td>
                      {dirty ? <span className="mc-chip dirty">Not saved</span>
                        : s ? <span className="mc-chip ok" title={s.updatedAt && s.updatedAt !== s.submittedAt ? `Last changed ${fmtDate(s.updatedAt)}` : undefined}>Saved {fmtDate(s.submittedAt)}</span>
                        : <span className="mc-chip missing">Not entered</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            {!loading && (
              <tfoot>
                <tr>
                  <td>Total so far</td>
                  <td className="num">{withCommas(String(Math.round(totals.salary)))}</td>
                  <td className="num">{withCommas(String(Math.round(totals.conveyance)))}</td>
                  <td className="num">{withCommas(String(Math.round(totals.others)))}</td>
                  <td />
                  <td className="num">{withCommas(String(Math.round(totals.salary + totals.conveyance + totals.others)))}</td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {problems.length > 0 && (
          <p className="mc-warn">
            {problems.map(m => monthName(m, true)).join(', ')}: {problems.some(m => missingSalary(draftOf(m))) ? 'enter Salary / Allowance (0 if none)' : ''}
            {problems.some(m => missingSalary(draftOf(m))) && problems.some(m => noteMissing(draftOf(m))) ? ' and ' : ''}
            {problems.some(m => noteMissing(draftOf(m))) ? 'say what Others was for' : ''} before saving.
          </p>
        )}
      </div>
    </>
  );
};

const AmountInput: React.FC<{ value: string; onChange: (v: string) => void; invalid?: boolean; label: string }> = ({ value, onChange, invalid, label }) => (
  <input
    className={`form-input mc-amt ${invalid ? 'invalid' : ''}`}
    inputMode="decimal"
    placeholder="Enter amount"
    value={withCommas(value)}
    onChange={e => onChange(cleanAmount(e.target.value))}
    aria-label={label}
  />
);

// ---------------------------------------------------------------------------
// Admin, Assistant Director and above: everyone for a month, and the whole year in Excel
// ---------------------------------------------------------------------------
const AllSubmissions: React.FC<{ fy: number }> = ({ fy }) => {
  const current = nowMonth();
  const openMonths = useMemo(() => fyMonths(fy).filter(m => m <= current), [fy, current]);
  const [month, setMonth] = useState(openMonths[Math.max(openMonths.length - 2, 0)] || '');
  const [people, setPeople] = useState<MonthlyCostPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'done' | 'missing'>('all');
  const [query, setQuery] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => { setMonth(openMonths[Math.max(openMonths.length - 2, 0)] || ''); }, [openMonths]);

  useEffect(() => {
    let on = true;
    setLoading(true);
    setError(null);
    monthlyCostService.all(fy)
      .then(p => { if (on) setPeople(p); })
      .catch(e => { if (on) setError(e?.message || 'Could not load submissions.'); })
      .finally(() => { if (on) setLoading(false); });
    return () => { on = false; };
  }, [fy]);

  const rows = useMemo(() => people.map(p => ({ ...p, entry: p.rows.find(r => r.month === month) })), [people, month]);
  const done = rows.filter(r => r.entry);
  const sum = done.reduce((t, r) => ({
    salary: t.salary + Number(r.entry!.salary), conveyance: t.conveyance + Number(r.entry!.conveyance), others: t.others + Number(r.entry!.others)
  }), { salary: 0, conveyance: 0, others: 0 });
  const q = query.trim().toLowerCase();
  const shown = rows
    .filter(r => (filter === 'all' ? true : filter === 'done' ? Boolean(r.entry) : !r.entry))
    .filter(r => !q || r.name.toLowerCase().includes(q) || r.empId.toLowerCase().includes(q) || r.designation.toLowerCase().includes(q))
    .sort((a, b) => Number(Boolean(b.entry)) - Number(Boolean(a.entry)) || a.name.localeCompare(b.name));

  const doExport = async () => {
    setExporting(true);
    try { await exportMonthlyCostWorkbook(people, fy, openMonths); } finally { setExporting(false); }
  };

  return (
    <>
      <div className="stat-pills mc-pills">
        <div className="stat-pill"><span className="stat-pill-label">SUBMITTED ({monthName(month, true).toUpperCase()})</span><span className="stat-pill-value" style={{ color: 'var(--teal-dark)' }}>{done.length} / {rows.length}</span></div>
        <div className="stat-pill"><span className="stat-pill-label">NOT SUBMITTED</span><span className="stat-pill-value" style={{ color: 'var(--maroon)' }}>{rows.length - done.length}</span></div>
        <div className="stat-pill"><span className="stat-pill-label">SALARY + CONVEYANCE</span><span className="stat-pill-value mc-pill-money">{bdt(sum.salary + sum.conveyance)}</span></div>
        <div className="stat-pill"><span className="stat-pill-label">OTHERS</span><span className="stat-pill-value mc-pill-money">{bdt(sum.others)}</span></div>
        <div className="stat-pill"><span className="stat-pill-label">TOTAL COST</span><span className="stat-pill-value mc-pill-money" style={{ color: 'var(--navy)' }}>{bdt(sum.salary + sum.conveyance + sum.others)}</span></div>
      </div>

      {error && <div className="mc-msg err">{error}</div>}

      <div className="table-card mc-card">
        <div className="mc-card-bar">
          <div className="mc-card-actions">
            <select className="form-select mc-month-pick" value={month} onChange={e => setMonth(e.target.value)} aria-label="Month">
              {openMonths.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
            <div className="mc-seg small">
              <button type="button" className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All ({rows.length})</button>
              <button type="button" className={filter === 'done' ? 'on' : ''} onClick={() => setFilter('done')}>Submitted ({done.length})</button>
              <button type="button" className={filter === 'missing' ? 'on' : ''} onClick={() => setFilter('missing')}>Not submitted ({rows.length - done.length})</button>
            </div>
            <label className="mc-search"><Search size={14} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, ID or designation" /></label>
          </div>
          <button type="button" className="btn btn-primary btn-sm" disabled={exporting || !people.length} onClick={() => void doExport()}>
            <Download size={14} /> {exporting ? 'Preparing…' : `Download ${fyLabel(fy)} (Excel)`}
          </button>
        </div>
        <div className="table-responsive">
          <table className="data-table teal-table mc-table">
            <thead>
              <tr>
                <th>Staff ID</th>
                <th>Name</th>
                <th>Designation</th>
                <th className="num">Salary / Allowance</th>
                <th className="num">Conveyance</th>
                <th className="num">Others</th>
                <th className="num">Total Cost</th>
                <th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8} className="mc-empty">Loading…</td></tr>
              ) : shown.length === 0 ? (
                <tr><td colSpan={8} className="mc-empty">Nobody matches.</td></tr>
              ) : shown.map(r => {
                const e = r.entry;
                return (
                  <tr key={r.userId} className={e ? '' : 'mc-row-missing'}>
                    <td className="mc-id">{r.empId}</td>
                    <td>{r.name}</td>
                    <td>{r.designation}</td>
                    <td className="num">{e ? withCommas(String(Number(e.salary))) : '—'}</td>
                    <td className="num">{e ? withCommas(String(Number(e.conveyance))) : '—'}</td>
                    <td className="num">
                      {e ? withCommas(String(Number(e.others))) : '—'}
                      {e && e.othersNote && <div className="mc-note-under">{e.othersNote}</div>}
                    </td>
                    <td className="num mc-total">{e ? withCommas(String(Number(e.salary) + Number(e.conveyance) + Number(e.others))) : '—'}</td>
                    <td>{e ? <span className="mc-chip ok">{fmtDate(e.submittedAt)}</span> : <span className="mc-chip missing">Not submitted</span>}</td>
                  </tr>
                );
              })}
            </tbody>
            {!loading && done.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={3}>Total ({done.length} submitted)</td>
                  <td className="num">{withCommas(String(Math.round(sum.salary)))}</td>
                  <td className="num">{withCommas(String(Math.round(sum.conveyance)))}</td>
                  <td className="num">{withCommas(String(Math.round(sum.others)))}</td>
                  <td className="num">{withCommas(String(Math.round(sum.salary + sum.conveyance + sum.others)))}</td>
                  <td />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
};
