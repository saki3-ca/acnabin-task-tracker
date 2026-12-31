import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Eye, FileUp, GraduationCap, Link2, Lock, RefreshCw, Trash2, Unlock } from 'lucide-react';
import { examResultLinkUrl, examResultService, ExamResultRow, ExamResultSet } from '../../services/examResultService';
import './examResults.css';

const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Which column is which, from a header row (or the default order Name, University, CGPA, Marks, Position). */
const COLS: { key: keyof ExamResultRow; test: RegExp }[] = [
  { key: 'name', test: /name/i },
  { key: 'university', test: /univ|institut|college/i },
  { key: 'cgpa', test: /cgpa|gpa|grade/i },
  { key: 'marks', test: /mark|score|total/i },
  { key: 'position', test: /pos|rank|merit|serial/i }
];

/** Rows copied from Excel (tab-separated) or a CSV, or read from an .xlsx, into result rows. */
const parseResultRows = (table: string[][]): { rows: ExamResultRow[]; problems: string[] } => {
  const lines = table.map(r => r.map(c => String(c ?? '').trim())).filter(r => r.some(c => c !== ''));
  if (!lines.length) return { rows: [], problems: [] };
  let idx: Record<string, number> = { name: 0, university: 1, cgpa: 2, marks: 3, position: 4 };
  let body = lines;
  const head = lines[0];
  if (head.some(c => /name/i.test(c)) && !head.some(c => /^\d+(\.\d+)?$/.test(c))) {
    idx = {};
    for (const col of COLS) {
      const i = head.findIndex((c, j) => col.test.test(c) && !Object.values(idx).includes(j));
      if (i >= 0) idx[col.key] = i;
    }
    body = lines.slice(1);
  }
  const problems: string[] = [];
  if (idx.name === undefined || idx.university === undefined || idx.cgpa === undefined) {
    problems.push('Could not find the Name, University and CGPA columns. Use the headers Name, University, CGPA, Marks, Position.');
    return { rows: [], problems };
  }
  const get = (r: string[], k: string) => (idx[k] === undefined ? '' : (r[idx[k]] ?? '').trim());
  const rows: ExamResultRow[] = [];
  body.forEach((r, n) => {
    const line = n + (body === lines ? 1 : 2);
    const row: ExamResultRow = {
      name: get(r, 'name').replace(/\s+/g, ' '),
      university: get(r, 'university').replace(/\s+/g, ' '),
      cgpa: get(r, 'cgpa'),
      marks: get(r, 'marks').replace(/,/g, '') || null,
      position: get(r, 'position').replace(/(st|nd|rd|th)$/i, '') || null
    };
    const g = Number(row.cgpa);
    if (row.name.length < 2) problems.push(`Row ${line}: name is missing.`);
    else if (!row.university) problems.push(`Row ${line} (${row.name}): university is missing.`);
    else if (row.cgpa === '' || !Number.isFinite(g) || g < 0 || g > 5) problems.push(`Row ${line} (${row.name}): CGPA "${row.cgpa}" is not a number from 0 to 5.`);
    else if (row.marks !== null && !Number.isFinite(Number(row.marks))) problems.push(`Row ${line} (${row.name}): Marks "${row.marks}" is not a number.`);
    else if (row.position !== null && !/^\d+$/.test(String(row.position))) problems.push(`Row ${line} (${row.name}): Position "${row.position}" is not a whole number.`);
    else rows.push(row);
  });
  // two applicants who would type the same name, university and CGPA
  const seen = new Map<string, string>();
  for (const r of rows) {
    const k = `${r.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${r.university.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${Number(r.cgpa).toFixed(2)}`;
    if (seen.has(k)) problems.push(`${r.name}: two rows have the same name, university and CGPA, so only one of them could see a result.`);
    seen.set(k, r.name);
  }
  return { rows, problems };
};

const textToTable = (text: string): string[][] =>
  text.replace(/\r/g, '').split('\n').map(l => (l.includes('\t') ? l.split('\t') : l.split(',')));

const xlsxToTable = async (file: File): Promise<string[][]> => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const ws = wb.worksheets[0];
  const out: string[][] = [];
  ws?.eachRow({ includeEmpty: false }, row => {
    const cells: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      const cell = row.getCell(c);
      const v: any = cell.value;
      cells.push(v && typeof v === 'object' && 'result' in v ? String(v.result ?? '') : cell.text ?? '');
    }
    out.push(cells);
  });
  return out;
};

/**
 * Admin Panel -> Exam Results.
 * Paste or upload the result list, get one link for all applicants. Each applicant sees only their own row
 * after typing their name, university and CGPA.
 */
export const ExamResultsAdmin: React.FC = () => {
  const [sets, setSets] = useState<ExamResultSet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<ExamResultSet | null>(null); // null = new list
  const [title, setTitle] = useState('');
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ set: ExamResultSet; rows: ExamResultRow[] } | null>(null);

  const load = useCallback(async () => {
    try {
      setSets(await examResultService.sets());
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load the result lists.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const parsed = useMemo(() => parseResultRows(textToTable(paste)), [paste]);

  const pickFile = async (file?: File | null) => {
    if (!file) return;
    setError(null);
    try {
      const table = /\.xlsx$/i.test(file.name) ? await xlsxToTable(file) : textToTable(await file.text());
      setPaste(table.map(r => r.join('\t')).join('\n'));
    } catch {
      setError('Could not read that file. Save it as .xlsx or .csv, or copy the rows from Excel and paste them below.');
    }
  };

  const startEdit = (s: ExamResultSet | null) => {
    setEditing(s);
    setTitle(s ? s.title : '');
    setPaste('');
    setNotice(null);
    setError(null);
  };

  const save = async () => {
    if (title.trim().length < 2) return setError('Give the exam a title, e.g. "Recruitment Exam, December 2026".');
    if (!parsed.rows.length) return setError('Paste or upload the result list first.');
    if (parsed.problems.length) return setError('Fix the rows listed below first.');
    if (editing && !window.confirm(`Replace all ${editing.rows} results of "${editing.title}" with these ${parsed.rows.length}? The link stays the same.`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await examResultService.save(editing?.id ?? null, title.trim(), parsed.rows);
      setNotice(editing ? `Saved ${parsed.rows.length} results. The link is unchanged.` : `Saved ${parsed.rows.length} results. Copy the link below and send it to the applicants.`);
      setCopied(null);
      setPaste('');
      setEditing(null);
      setTitle('');
      await load();
      if (!editing) void copyLink(res.code, false);
    } catch (e: any) {
      setError(e?.message || 'Could not save the results.');
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async (code: string, mark = true) => {
    try { await navigator.clipboard.writeText(examResultLinkUrl(code)); if (mark) setCopied(code); } catch { }
  };

  const toggleOpen = async (s: ExamResultSet) => {
    if (s.open && !window.confirm(`Close the link for "${s.title}"? Applicants will no longer be able to see their result.`)) return;
    try { await examResultService.setOpen(s.id, !s.open); await load(); } catch (e: any) { setError(e?.message || 'Could not change the link.'); }
  };

  const remove = async (s: ExamResultSet) => {
    if (!window.confirm(`Delete "${s.title}" and all ${s.rows} results? The link stops working. This cannot be undone.`)) return;
    try { await examResultService.remove(s.id); if (viewing?.set.id === s.id) setViewing(null); await load(); } catch (e: any) { setError(e?.message || 'Could not delete.'); }
  };

  const view = async (s: ExamResultSet) => {
    if (viewing?.set.id === s.id) return setViewing(null);
    try { setViewing({ set: s, rows: await examResultService.rows(s.id) }); } catch (e: any) { setError(e?.message || 'Could not load the results.'); }
  };

  return (
    <div className="er-admin">
      {/* 1. Add or replace a result list */}
      <div className="table-card">
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><GraduationCap size={16} /><span>{editing ? `REPLACE RESULTS: ${editing.title.toUpperCase()}` : 'NEW EXAM RESULT LINK'}</span></div>
        </div>
        <div className="er-admin-body">
          <p className="er-muted">
            Copy the result rows from Excel and paste them below, or upload the .xlsx file. Columns: <strong>Name, University, CGPA, Marks, Position</strong>
            {' '}(a header row is fine). If Position is empty for everyone, it is worked out from Marks. You get one link for all applicants; each one
            types their name, picks their university and types their CGPA, and sees only their own row.
          </p>
          <div className="er-row">
            <div className="form-field" style={{ flex: 1, minWidth: 240 }}>
              <label htmlFor="er-title">Exam title</label>
              <input id="er-title" className="form-input" value={title} maxLength={150} placeholder="e.g. Recruitment Exam, December 2026" onChange={e => setTitle(e.target.value)} />
            </div>
            <label className="btn btn-secondary btn-sm" style={{ alignSelf: 'flex-end', display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <FileUp size={13} /> Upload .xlsx / .csv
              <input type="file" accept=".xlsx,.csv,.txt" style={{ display: 'none' }} onChange={e => { void pickFile(e.target.files?.[0]); e.currentTarget.value = ''; }} />
            </label>
          </div>
          <textarea className="form-input er-paste" value={paste} onChange={e => setPaste(e.target.value)}
            placeholder={'Name\tUniversity\tCGPA\tMarks\tPosition\nRahim Uddin\tUniversity of Dhaka\t3.65\t78\t1'} aria-label="Result rows" />

          {paste.trim() && (
            <div className="er-row">
              <span className={`er-chip ${parsed.problems.length ? 'off' : 'ok'}`}>{parsed.rows.length} row{parsed.rows.length === 1 ? '' : 's'} ready</span>
              {parsed.problems.length > 0 && <span className="er-warn">{parsed.problems.length} problem{parsed.problems.length === 1 ? '' : 's'} to fix</span>}
            </div>
          )}
          {parsed.problems.length > 0 && (
            <ul className="er-warn" style={{ margin: 0, paddingLeft: 18 }}>
              {parsed.problems.slice(0, 12).map((p, i) => <li key={i}>{p}</li>)}
              {parsed.problems.length > 12 && <li>…and {parsed.problems.length - 12} more</li>}
            </ul>
          )}

          {parsed.rows.length > 0 && !parsed.problems.length && (
            <div className="table-responsive" style={{ maxHeight: 260, overflow: 'auto' }}>
              <table className="data-table maroon-table">
                <thead><tr><th style={{ textAlign: 'left' }}>Name</th><th style={{ textAlign: 'left' }}>University</th><th>CGPA</th><th>Marks</th><th>Position</th></tr></thead>
                <tbody>
                  {parsed.rows.slice(0, 50).map((r, i) => (
                    <tr key={i}><td>{r.name}</td><td>{r.university}</td><td style={{ textAlign: 'center' }}>{Number(r.cgpa).toFixed(2)}</td><td style={{ textAlign: 'center' }}>{r.marks ?? '—'}</td><td style={{ textAlign: 'center' }}>{r.position ?? '—'}</td></tr>
                  ))}
                </tbody>
              </table>
              {parsed.rows.length > 50 && <p className="er-muted" style={{ padding: '6px 10px' }}>Showing 50 of {parsed.rows.length}.</p>}
            </div>
          )}

          <div className="er-row">
            <button type="button" className="btn btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }} disabled={busy} onClick={() => void save()}>
              {editing ? <RefreshCw size={13} /> : <Link2 size={13} />} {busy ? 'Saving…' : editing ? 'Replace results' : 'Save and make link'}
            </button>
            {editing && <button type="button" className="btn btn-secondary btn-sm" onClick={() => startEdit(null)}>Cancel</button>}
            {notice && <span style={{ fontSize: 12, fontWeight: 600, color: '#166534' }}>{notice}</span>}
          </div>
        </div>
      </div>

      {error && <div className="auth-alert-error" style={{ margin: 0 }}>{error}</div>}

      {/* 2. The links */}
      <div className="table-card">
        <div className="banner-strip banner-maroon" style={{ justifyContent: 'center', padding: '0 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><Link2 size={16} /><span>RESULT LINKS</span></div>
        </div>
        <div className="er-admin-body">
          {loading ? <div className="loading-indicator">Loading…</div> : sets.length === 0 ? (
            <p className="er-muted">No result lists yet.</p>
          ) : sets.map(s => (
            <div key={s.id} className="er-set">
              <div className="er-row">
                <span className={`er-chip ${s.open ? 'ok' : 'off'}`}>{s.open ? 'Open' : 'Closed'}</span>
                <strong>{s.title}</strong>
                <span className="er-muted">{s.rows} applicants · {s.viewed} have looked · made {fmtDate(s.createdAt)}</span>
              </div>
              <div className="er-link-row">
                <input className="form-input" readOnly value={examResultLinkUrl(s.code)} onFocus={e => e.currentTarget.select()} aria-label="Link" />
                <button type="button" className="btn btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void copyLink(s.code)}>
                  {copied === s.code ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void view(s)}><Eye size={13} /> {viewing?.set.id === s.id ? 'Hide' : 'Results'}</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => startEdit(s)}><RefreshCw size={13} /> Replace</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void toggleOpen(s)}>{s.open ? <><Lock size={13} /> Close</> : <><Unlock size={13} /> Open</>}</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#B91C1C' }} onClick={() => void remove(s)}><Trash2 size={13} /> Delete</button>
              </div>
              {viewing?.set.id === s.id && (
                <div className="table-responsive" style={{ maxHeight: 360, overflow: 'auto' }}>
                  <table className="data-table maroon-table">
                    <thead><tr><th style={{ textAlign: 'left' }}>Name</th><th style={{ textAlign: 'left' }}>University</th><th>CGPA</th><th>Marks</th><th>Position</th><th>Looked</th></tr></thead>
                    <tbody>
                      {viewing.rows.map((r, i) => (
                        <tr key={i}>
                          <td>{r.name}</td><td>{r.university}</td>
                          <td style={{ textAlign: 'center' }}>{Number(r.cgpa).toFixed(2)}</td>
                          <td style={{ textAlign: 'center' }}>{r.marks ?? '—'}</td>
                          <td style={{ textAlign: 'center' }}>{r.position ?? '—'}</td>
                          <td style={{ textAlign: 'center' }} title={r.lastViewed ? `Last ${fmtDate(r.lastViewed)}` : ''}>{r.views ? `${r.views}×` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
