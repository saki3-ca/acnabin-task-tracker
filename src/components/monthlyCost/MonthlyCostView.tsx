import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, Info, Save, Search, User as UserIcon, Users, Wand2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { canViewManpower, getDesignationBadgeClass } from '../../lib/permissions';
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
/** Same as the Manpower tab: ৳ with Bangladeshi grouping (17,08,500) */
export const bdt = (n: number) => `৳ ${Math.round(n).toLocaleString('en-IN')}`;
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
  // Bangladeshi grouping: last three digits, then pairs (1,08,500)
  const g = int.length > 3 ? `${int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${int.slice(-3)}` : int;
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
// The tab. Built from the same pieces as the Manpower tab (stat-pills, filter-bar,
// table-card with banner-strip banner-maroon, data-table maroon-table), so switching
// between the two tabs looks the same.
// ---------------------------------------------------------------------------
type View = 'mine' | 'all';

export const MonthlyCostView: React.FC = () => {
  const { currentUser } = useAuth();
  const canReview = canViewManpower(currentUser);
  const isAdmin = currentUser?.role === 'ADMIN';
  // Admin has no salary of their own, so they land on the review
  const [view, setView] = useState<View>(isAdmin ? 'all' : 'mine');
  const thisFy = fyStartOf(nowMonth());
  const [fy, setFy] = useState(thisFy);

  if (!currentUser) return null;

  const switcher = (
    <ViewSwitcherPill
      view={view}
      onView={canReview && !isAdmin ? setView : undefined}
      fy={fy}
      onFy={setFy}
      fyChoices={[thisFy, thisFy - 1]}
    />
  );

  return (
    <div className="tab-pane">
      {view === 'mine' ? <MyMonthlyCost fy={fy} switcher={switcher} /> : <AllSubmissions fy={fy} switcher={switcher} />}
    </div>
  );
};

/** Slot 5 of the stat row, styled like the Manpower tab's Details / Summary switcher. */
const ViewSwitcherPill: React.FC<{
  view: View;
  onView?: (v: View) => void;
  fy: number;
  onFy: (y: number) => void;
  fyChoices: number[];
}> = ({ view, onView, fy, onFy, fyChoices }) => (
  <div className="stat-pill mc-switch-pill">
    {onView && (
      <div className="segmented-control" style={{ width: '100%', flex: '0 0 38px', height: '38px' }}>
        <button type="button" onClick={() => onView('mine')} className={`segmented-btn ${view === 'mine' ? 'active' : ''}`} style={{ padding: '6px 10px', fontSize: '12px', gap: '5px' }}>
          <UserIcon size={13} /> My Cost
        </button>
        <button type="button" onClick={() => onView('all')} className={`segmented-btn ${view === 'all' ? 'active' : ''}`} style={{ padding: '6px 10px', fontSize: '12px', gap: '5px' }}>
          <Users size={13} /> All Staff
        </button>
      </div>
    )}
    <div className="mc-fy-row">
      <span>Year:</span>
      <select value={fy} onChange={e => onFy(Number(e.target.value))} aria-label="Financial year">
        {fyChoices.map(y => <option key={y} value={y}>{fyLabel(y)} (Jul–Jun)</option>)}
      </select>
    </div>
  </div>
);

const BannerButton: React.FC<{ onClick: () => void; disabled?: boolean; title?: string; children: React.ReactNode }> = ({ onClick, disabled, title, children }) => (
  <button type="button" className="mc-banner-btn" onClick={onClick} disabled={disabled} title={title}>{children}</button>
);

const DesignationBadge: React.FC<{ designation: string; empId: string }> = ({ designation, empId }) => (
  <span className={`role-badge ${getDesignationBadgeClass(designation as any, empId)}`} style={{ fontSize: '11px', padding: '2px 8px' }}>
    {designation}
  </span>
);

// ---------------------------------------------------------------------------
// My own months
// ---------------------------------------------------------------------------
const MyMonthlyCost: React.FC<{ fy: number; switcher: React.ReactNode }> = ({ fy, switcher }) => {
  const { currentUser } = useAuth();
  const months = useMemo(() => fyMonths(fy), [fy]);
  const current = nowMonth();
  const [saved, setSaved] = useState<Record<string, MonthlyCostRow>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [defaults, setDefaults] = useState<{ salary: number; conveyance: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showHelp, setShowHelp] = useState(false);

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
      <div className="stat-pills">
        <div className="stat-pill">
          <span className="stat-pill-label">MONTHS SUBMITTED</span>
          <span className="stat-pill-value">{String(submittedCount).padStart(2, '0')} / {String(openCount).padStart(2, '0')}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">SALARY / ALLOWANCE</span>
          <span className="stat-pill-value" style={{ color: 'var(--navy, #1B2A6B)' }}>{bdt(totals.salary)}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">CONVEYANCE + OTHERS</span>
          <span className="stat-pill-value" style={{ color: '#03543F' }}>{bdt(totals.conveyance + totals.others)}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">TOTAL COST ({fyLabel(fy)})</span>
          <span className="stat-pill-value" style={{ color: 'var(--maroon, #800000)' }}>{bdt(totals.salary + totals.conveyance + totals.others)}</span>
        </div>
        {switcher}
      </div>

      {/* Who is submitting: taken from the login, never typed. Same white bar as Manpower's filters. */}
      <div className="filter-bar mc-bar">
        <div className="mc-who">
          <span className="mc-id">{currentUser.empId}</span>
          <strong>{currentUser.name}</strong>
          <DesignationBadge designation={currentUser.designation} empId={currentUser.empId} />
          <span className="mc-muted-text">Taken from your login, so you do not type your ID.</span>
        </div>
        <div className="mc-bar-right">
          {defaults && emptyOpen.length > 0 && (
            <button type="button" className="btn btn-secondary btn-sm mc-inline-btn" onClick={fillFromManpower} title="Puts your Manpower salary and conveyance into the months you have not filled">
              <Wand2 size={13} /> Fill {emptyOpen.length} empty month{emptyOpen.length === 1 ? '' : 's'} from Manpower
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm mc-inline-btn" onClick={() => setShowHelp(s => !s)}>
            <Info size={13} /> What goes in each column?
          </button>
        </div>
        {showHelp && (
          <dl className="mc-help-grid">
            <div><dt>Salary / Allowance</dt><dd>Your monthly salary (employees) or monthly allowance (students and trainees), as paid for that month.</dd></div>
            <div><dt>Conveyance</dt><dd>The fixed monthly conveyance or transport allowance the firm pays you.</dd></div>
            <div><dt>Others</dt><dd>Anything else the firm paid you for that month: mobile bill, overtime or late-night food, out-of-station (field) allowance, festival bonus, reimbursed travel. Say what it was for. Leave empty if nothing.</dd></div>
            <div><dt>Amounts</dt><dd>In Taka (BDT), numbers only. Commas are added for you.</dd></div>
          </dl>
        )}
      </div>

      {msg && (msg.ok
        ? <div className="mc-msg ok"><CheckCircle2 size={15} />{msg.text}</div>
        : <div className="auth-alert-error" style={{ margin: 0 }}>{msg.text}</div>)}

      <div className="table-card">
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <span className="mc-banner-tag"><span className="dot" />{fyLabel(fy)}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <UserIcon size={16} />
            <span>MY MONTHLY COST</span>
          </div>
          <BannerButton onClick={() => void saveAll()} disabled={!changed.length || problems.length > 0 || saving}>
            <Save size={12} /> {saving ? 'Saving…' : changed.length ? `Save ${changed.length} month${changed.length === 1 ? '' : 's'}` : 'All saved'}
          </BannerButton>
        </div>
        <div className="table-responsive">
          <table className="data-table maroon-table mc-table">
            <thead>
              <tr>
                <th style={{ width: '40px', textAlign: 'center' }}>SL.</th>
                <th style={{ textAlign: 'left' }}>Month</th>
                <th style={{ textAlign: 'right' }}>Salary / Allowance</th>
                <th style={{ textAlign: 'right' }}>Conveyance</th>
                <th style={{ textAlign: 'right' }}>Others</th>
                <th style={{ textAlign: 'left' }}>Others: what was it for?</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'center' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={8}><div className="loading-indicator">Loading your monthly cost…</div></td></tr>
              ) : months.map((m, idx) => {
                const d = draftOf(m);
                const isOpen = open(m);
                const s = saved[m];
                const dirty = isOpen && !isBlank(d) && !sameDraft(d, toDraft(s));
                const total = amt(d.salary) + amt(d.conveyance) + amt(d.others);
                const sl = <td style={{ textAlign: 'center', fontWeight: 600, color: 'var(--ink-muted)' }}>{idx + 1}</td>;
                if (!isOpen) {
                  return (
                    <tr key={m} className="mc-future">
                      {sl}
                      <td>{monthName(m)}</td>
                      <td colSpan={5} className="mc-muted">Opens on 1 {monthName(m)}</td>
                      <td style={{ textAlign: 'center' }}><span className="mc-chip upcoming">Upcoming</span></td>
                    </tr>
                  );
                }
                return (
                  <tr key={m} className={dirty ? 'mc-dirty' : ''}>
                    {sl}
                    <td style={{ fontWeight: 600, color: 'var(--ink)', whiteSpace: 'nowrap' }}>{monthName(m)}{m === current && <span className="mc-now">this month</span>}</td>
                    <td style={{ textAlign: 'right' }}><AmountInput value={d.salary} onChange={v => set(m, { salary: v })} invalid={dirty && missingSalary(d)} label={`Salary ${monthName(m)}`} /></td>
                    <td style={{ textAlign: 'right' }}><AmountInput value={d.conveyance} onChange={v => set(m, { conveyance: v })} label={`Conveyance ${monthName(m)}`} /></td>
                    <td style={{ textAlign: 'right' }}><AmountInput value={d.others} onChange={v => set(m, { others: v })} label={`Others ${monthName(m)}`} /></td>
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
                    <td className="mc-money mc-total">{total ? bdt(total) : '—'}</td>
                    <td style={{ textAlign: 'center' }}>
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
                <tr className="mc-foot">
                  <td />
                  <td>Total so far</td>
                  <td className="mc-money">{bdt(totals.salary)}</td>
                  <td className="mc-money">{bdt(totals.conveyance)}</td>
                  <td className="mc-money">{bdt(totals.others)}</td>
                  <td />
                  <td className="mc-money mc-total">{bdt(totals.salary + totals.conveyance + totals.others)}</td>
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
const AllSubmissions: React.FC<{ fy: number; switcher: React.ReactNode }> = ({ fy, switcher }) => {
  const current = nowMonth();
  const openMonths = useMemo(() => fyMonths(fy).filter(m => m <= current), [fy, current]);
  // last month by default: this month's entries are usually still coming in
  const [month, setMonth] = useState(openMonths[Math.max(openMonths.length - 2, 0)] || '');
  const [people, setPeople] = useState<MonthlyCostPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'' | 'done' | 'missing'>('');
  const [designation, setDesignation] = useState('');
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
  const designations = useMemo(() => [...new Set(people.map(p => p.designation))].sort(), [people]);
  const done = rows.filter(r => r.entry);
  const sum = done.reduce((t, r) => ({
    salary: t.salary + Number(r.entry!.salary), conveyance: t.conveyance + Number(r.entry!.conveyance), others: t.others + Number(r.entry!.others)
  }), { salary: 0, conveyance: 0, others: 0 });
  const q = query.trim().toLowerCase();
  const shown = rows
    .filter(r => (filter === '' ? true : filter === 'done' ? Boolean(r.entry) : !r.entry))
    .filter(r => !designation || r.designation === designation)
    .filter(r => !q || r.name.toLowerCase().includes(q) || r.empId.toLowerCase().includes(q))
    .sort((a, b) => Number(Boolean(b.entry)) - Number(Boolean(a.entry)) || a.name.localeCompare(b.name));

  const doExport = async () => {
    setExporting(true);
    try { await exportMonthlyCostWorkbook(people, fy, openMonths); } finally { setExporting(false); }
  };

  const ctl = { height: '36px', fontSize: '12.5px', width: '100%' } as const;

  return (
    <>
      <div className="stat-pills">
        <div className="stat-pill">
          <span className="stat-pill-label">SUBMITTED ({monthName(month, true).toUpperCase()})</span>
          <span className="stat-pill-value">{String(done.length).padStart(2, '0')} / {String(rows.length).padStart(2, '0')}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">TOTAL SALARY / ALLOWANCE</span>
          <span className="stat-pill-value" style={{ color: 'var(--navy, #1B2A6B)' }}>{bdt(sum.salary)}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">CONVEYANCE + OTHERS</span>
          <span className="stat-pill-value" style={{ color: '#03543F' }}>{bdt(sum.conveyance + sum.others)}</span>
        </div>
        <div className="stat-pill">
          <span className="stat-pill-label">GRAND TOTAL COST</span>
          <span className="stat-pill-value" style={{ color: 'var(--maroon, #800000)' }}>{bdt(sum.salary + sum.conveyance + sum.others)}</span>
        </div>
        {switcher}
      </div>

      {/* Same filter bar as Manpower */}
      <div className="filter-bar mc-bar">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', flex: 1 }}>
          <div style={{ position: 'relative', minWidth: '220px', flex: '1 1 240px' }}>
            <Search size={15} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-soft)' }} />
            <input type="text" className="form-input" style={{ ...ctl, paddingLeft: '32px' }} placeholder="Search by name or EMP/STD ID…" value={query} onChange={e => setQuery(e.target.value)} />
          </div>
          <div style={{ minWidth: '150px', flex: '1 1 150px' }}>
            <select className="form-select" style={ctl} value={month} onChange={e => setMonth(e.target.value)} aria-label="Month">
              {openMonths.map(m => <option key={m} value={m}>{monthName(m)}</option>)}
            </select>
          </div>
          <div style={{ minWidth: '150px', flex: '1 1 150px' }}>
            <select className="form-select" style={ctl} value={filter} onChange={e => setFilter(e.target.value as typeof filter)} aria-label="Status">
              <option value="">Submitted and not submitted</option>
              <option value="done">Submitted only</option>
              <option value="missing">Not submitted only</option>
            </select>
          </div>
          <div style={{ minWidth: '150px', flex: '1 1 150px' }}>
            <select className="form-select" style={ctl} value={designation} onChange={e => setDesignation(e.target.value)} aria-label="Designation">
              <option value="">All Designations</option>
              {designations.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
        </div>
        <div style={{ fontSize: '12px', color: 'var(--ink-soft)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#16a34a' }} />
          Showing {shown.length} of {rows.length} active members
        </div>
      </div>

      {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

      <div className="table-card">
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <span className="mc-banner-tag"><span className="dot" />{monthName(month)}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Users size={16} />
            <span>MONTHLY COST SUBMISSIONS</span>
          </div>
          <BannerButton onClick={() => void doExport()} disabled={exporting || !people.length} title={`Whole ${fyLabel(fy)}, every month`}>
            <Download size={12} /> {exporting ? 'Preparing…' : 'Export Excel'}
          </BannerButton>
        </div>
        <div className="table-responsive" style={{ minHeight: '440px' }}>
          <table className="data-table maroon-table mc-table">
            <thead>
              <tr>
                <th style={{ width: '40px', textAlign: 'center' }}>SL.</th>
                <th style={{ width: '110px', textAlign: 'center' }}>EMP/STD</th>
                <th style={{ textAlign: 'left' }}>Name</th>
                <th style={{ textAlign: 'center' }}>Designation</th>
                <th style={{ textAlign: 'right' }}>Salary</th>
                <th style={{ textAlign: 'right' }}>Conveyance</th>
                <th style={{ textAlign: 'right' }}>Others</th>
                <th style={{ textAlign: 'right' }}>Total</th>
                <th style={{ textAlign: 'center' }}>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={9}><div className="loading-indicator">Loading submissions…</div></td></tr>
              ) : shown.length === 0 ? (
                <tr><td colSpan={9} className="empty-state" style={{ padding: '48px 16px', textAlign: 'center' }}>Nobody matches these filters.</td></tr>
              ) : shown.map((r, idx) => {
                const e = r.entry;
                return (
                  <tr key={r.userId} className={e ? '' : 'mc-row-missing'}>
                    <td style={{ textAlign: 'center', fontWeight: 600, color: 'var(--ink-muted)' }}>{idx + 1}</td>
                    <td className="mc-id-cell">{r.empId}</td>
                    <td style={{ fontWeight: 600, color: 'var(--ink)' }}>{r.name}</td>
                    <td style={{ textAlign: 'center' }}><DesignationBadge designation={r.designation} empId={r.empId} /></td>
                    <td className="mc-money">{e ? bdt(Number(e.salary)) : '—'}</td>
                    <td className="mc-money">{e ? bdt(Number(e.conveyance)) : '—'}</td>
                    <td className="mc-money">
                      {e ? bdt(Number(e.others)) : '—'}
                      {e && e.othersNote && <div className="mc-note-under">{e.othersNote}</div>}
                    </td>
                    <td className="mc-money mc-total">{e ? bdt(Number(e.salary) + Number(e.conveyance) + Number(e.others)) : '—'}</td>
                    <td style={{ textAlign: 'center' }}>{e ? <span className="mc-chip ok">{fmtDate(e.submittedAt)}</span> : <span className="mc-chip missing">Not submitted</span>}</td>
                  </tr>
                );
              })}
            </tbody>
            {!loading && done.length > 0 && (
              <tfoot>
                <tr className="mc-foot">
                  <td />
                  <td colSpan={3}>Total ({done.length} submitted)</td>
                  <td className="mc-money">{bdt(sum.salary)}</td>
                  <td className="mc-money">{bdt(sum.conveyance)}</td>
                  <td className="mc-money">{bdt(sum.others)}</td>
                  <td className="mc-money mc-total">{bdt(sum.salary + sum.conveyance + sum.others)}</td>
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
