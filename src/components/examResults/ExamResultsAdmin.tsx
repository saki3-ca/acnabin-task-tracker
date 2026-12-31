import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Eye, FileUp, GraduationCap, Link2, Lock, RefreshCw, Trash2, Unlock } from 'lucide-react';
import { examResultLinkUrl, examResultService, ExamResultRow, ExamResultSet } from '../../services/examResultService';
import './examResults.css';

const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Which column is which, from a header row (or the default order Name, Marks, Position). */
const COLS: { key: keyof ExamResultRow; test: RegExp }[] = [
  { key: 'name', test: /name|candidate|applicant/i },
  { key: 'accessId', test: /^\s*(result\s*)?id\s*$|result\s*id|access/i },
  { key: 'university', test: /univ|institut|college/i },
  { key: 'cgpa', test: /cgpa|gpa|grade/i },
  { key: 'marks', test: /mark|score|total/i },
  { key: 'position', test: /pos|rank|merit/i }
];

/** Rows copied from Excel (tab-separated) or a CSV, or read from an .xlsx, into result rows. */
const parseResultRows = (table: string[][]): { rows: ExamResultRow[]; problems: string[] } => {
  const lines = table.map(r => r.map(c => String(c ?? '').trim())).filter(r => r.some(c => c !== ''));
  if (!lines.length) return { rows: [], problems: [] };
  let idx: Record<string, number> = { name: 0, marks: 1, position: 2 };
  let body = lines;
  const head = lines[0];
  const hasHeader = head.some(c => COLS[0].test.test(c)) && !head.some(c => /^\d+(\.\d+)?$/.test(c));
  if (hasHeader) {
    idx = {};
    for (const col of COLS) {
      const i = head.findIndex((c, j) => col.test.test(c) && !Object.values(idx).includes(j));
      if (i >= 0) idx[col.key] = i;
    }
    body = lines.slice(1);
  }
  const problems: string[] = [];
  if (idx.name === undefined) {
    problems.push('Could not find the Name column. Use the headers Name (or Candidate), Marks, Position.');
    return { rows: [], problems };
  }
  const get = (r: string[], k: string) => (idx[k] === undefined ? '' : (r[idx[k]] ?? '').trim());
  const rows: ExamResultRow[] = [];
  body.forEach((r, n) => {
    const line = n + (hasHeader ? 2 : 1);
    const row: ExamResultRow = {
      name: get(r, 'name').replace(/\s+/g, ' '),
      accessId: get(r, 'accessId').toUpperCase() || null,
      university: get(r, 'university').replace(/\s+/g, ' ') || null,
      cgpa: get(r, 'cgpa') || null,
      marks: get(r, 'marks').replace(/,/g, '') || null,
      position: get(r, 'position').replace(/(st|nd|rd|th)$/i, '') || null
    };
    const g = Number(row.cgpa);
    if (row.name.length < 2) problems.push(`Row ${line}: name is missing.`);
    else if (row.cgpa !== null && (!Number.isFinite(g) || g < 0 || g > 5)) problems.push(`Row ${line} (${row.name}): CGPA "${row.cgpa}" is not a number from 0 to 5.`);
    else if (row.marks !== null && !Number.isFinite(Number(row.marks))) problems.push(`Row ${line} (${row.name}): Marks "${row.marks}" is not a number.`);
    else if (row.position !== null && !/^\d+$/.test(String(row.position))) problems.push(`Row ${line} (${row.name}): Position "${row.position}" is not a whole number.`);
    else if (row.accessId && row.accessId.replace(/[^A-Z0-9]/g, '').length < 4) problems.push(`Row ${line} (${row.name}): Result ID "${row.accessId}" is too short.`);
    else rows.push(row);
  });
  const seen = new Set<string>();
  for (const r of rows) {
    if (!r.accessId) continue;
    const k = r.accessId.replace(/[^A-Z0-9]/g, '');
    if (seen.has(k)) problems.push(`Result ID ${r.accessId} is used twice.`);
    seen.add(k);
  }
  return { rows, problems };
};

/** Excel list of every candidate's Result ID, for the result emails. */
const downloadIdList = async (set: ExamResultSet, rows: ExamResultRow[]) => {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Result IDs');
  ws.columns = [
    { header: 'Name', key: 'name', width: 30 },
    { header: 'Result ID', key: 'id', width: 14 },
    { header: 'Marks', key: 'marks', width: 10 },
    { header: 'Position', key: 'pos', width: 10 },
    { header: 'Email', key: 'email', width: 30 },
    { header: 'Result link', key: 'link', width: 42 }
  ];
  const link = examResultLinkUrl(set.code);
  rows.forEach(r => ws.addRow({ name: r.name, id: r.accessId || '', marks: r.marks === null ? '' : Number(r.marks), pos: r.position === null ? '' : Number(r.position), email: '', link }));
  const h = ws.getRow(1);
  h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  h.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF800000' } }; });
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${set.title.replace(/[^\w -]+/g, '').trim() || 'Exam'} - Result IDs.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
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
 * Paste or upload the result list, get one link for all candidates. Every candidate gets a Result ID;
 * with their name and that ID they see only their own row.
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
      await examResultService.save(editing?.id ?? null, title.trim(), parsed.rows);
      setNotice(editing ? `Saved ${parsed.rows.length} results. The link is unchanged.` : `Saved ${parsed.rows.length} results. Use "ID list" below to get every candidate's Result ID for the emails.`);
      setCopied(null);
      setPaste('');
      setEditing(null);
      setTitle('');
      await load();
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

  const downloadIds = async (s: ExamResultSet) => {
    try { await downloadIdList(s, await examResultService.rows(s.id)); } catch (e: any) { setError(e?.message || 'Could not make the list.'); }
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
            Copy the result rows from Excel and paste them below, or upload the .xlsx file. Columns: <strong>Name, Marks, Position</strong>
            {' '}(a header row is fine; University, CGPA and Result ID columns are optional). If Position is empty for everyone, it is worked out
            from Marks. Every candidate gets a Result ID. Send each one the link and their ID; with their name and ID they see only their own row.
            Replacing the list keeps each name's ID.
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
            placeholder={'Candidate\tMarks\nRahim Uddin\t55.0'} aria-label="Result rows" />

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
                <thead><tr><th style={{ textAlign: 'left' }}>Name</th><th style={{ textAlign: 'left' }}>Result ID</th><th>Marks</th><th>Position</th></tr></thead>
                <tbody>
                  {parsed.rows.slice(0, 50).map((r, i) => (
                    <tr key={i}><td>{r.name}</td><td style={{ fontFamily: 'monospace' }}>{r.accessId || <span className="er-muted">made on save</span>}</td><td style={{ textAlign: 'center' }}>{r.marks ?? '—'}</td><td style={{ textAlign: 'center' }}>{r.position ?? 'from Marks'}</td></tr>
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
                <span className="er-muted">{s.rows} candidates · {s.viewed} have looked · made {fmtDate(s.createdAt)}</span>
              </div>
              <div className="er-link-row">
                <input className="form-input" readOnly value={examResultLinkUrl(s.code)} onFocus={e => e.currentTarget.select()} aria-label="Link" />
                <button type="button" className="btn btn-primary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void copyLink(s.code)}>
                  {copied === s.code ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void view(s)}><Eye size={13} /> {viewing?.set.id === s.id ? 'Hide' : 'Results'}</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void downloadIds(s)}><Download size={13} /> ID list</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => startEdit(s)}><RefreshCw size={13} /> Replace</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }} onClick={() => void toggleOpen(s)}>{s.open ? <><Lock size={13} /> Close</> : <><Unlock size={13} /> Open</>}</button>
                <button type="button" className="btn btn-secondary btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#B91C1C' }} onClick={() => void remove(s)}><Trash2 size={13} /> Delete</button>
              </div>
              {viewing?.set.id === s.id && (
                <div className="table-responsive" style={{ maxHeight: 360, overflow: 'auto' }}>
                  <table className="data-table maroon-table">
                    <thead><tr><th style={{ textAlign: 'left' }}>Name</th><th style={{ textAlign: 'left' }}>Result ID</th><th>Marks</th><th>Position</th><th>Looked</th></tr></thead>
                    <tbody>
                      {viewing.rows.map((r, i) => (
                        <tr key={i}>
                          <td>{r.name}{r.university ? <div className="er-muted">{r.university}{r.cgpa != null ? ` · CGPA ${Number(r.cgpa).toFixed(2)}` : ''}</div> : null}</td>
                          <td style={{ fontFamily: 'monospace' }}>{r.accessId || '—'}</td>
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
