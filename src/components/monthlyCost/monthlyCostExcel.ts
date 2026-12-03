// Monthly Cost download: one sheet laid out like the old Google Form sheet
// (Name, Staff ID, then Salary / Conveyance / Others / Total for each month), plus a sheet of the Others notes.
// exceljs is loaded only when someone downloads.
import { MonthlyCostPerson } from '../../types';
import { expectsMonth } from './monthHelpers';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (ym: string) => `${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;

export async function exportMonthlyCostWorkbook(people: MonthlyCostPerson[], fyStart: number, months: string[]): Promise<void> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'ACNABIN Task Tracker';
  const fy = `FY ${fyStart}-${String(fyStart + 1).slice(2)}`;

  const ws = wb.addWorksheet('Monthly Cost', { views: [{ state: 'frozen', xSplit: 3, ySplit: 2 }] });
  const parts = ['Salary / Allowance', 'Conveyance', 'Others', 'Total'];
  const top: string[] = ['Staff ID', 'Name', 'Designation'];
  const sub: string[] = ['', '', ''];
  months.forEach(m => { parts.forEach((p, i) => { top.push(i === 0 ? label(m) : ''); sub.push(p); }); });
  top.push('Year to date'); sub.push('Total Cost');
  ws.addRow(top);
  ws.addRow(sub);
  ['A', 'B', 'C'].forEach(c => ws.mergeCells(`${c}1:${c}2`));
  months.forEach((_, k) => ws.mergeCells(1, 4 + k * 4, 1, 7 + k * 4));

  const money = '#,##0;[Red]-#,##0;"-"';
  people.forEach(p => {
    const vals: (string | number | null)[] = [p.empId, p.name, p.viaLink ? `${p.designation} (left, via link)` : p.active === false ? `${p.designation} (left)` : p.designation];
    months.forEach(m => {
      const r = p.rows.find(x => x.month === m);
      if (!r) { vals.push(null, null, null, null); return; }
      vals.push(Number(r.salary), Number(r.conveyance), Number(r.others), null);
    });
    vals.push(null);
    const row = ws.addRow(vals);
    const n = row.number;
    months.forEach((m, k) => {
      const c = 4 + k * 4;
      if (!expectsMonth(p, m)) {
        // someone sent a link is only asked for some months: the others are not theirs to fill
        row.getCell(c).value = '—';
        ws.mergeCells(n, c, n, c + 3);
        row.getCell(c).font = { color: { argb: 'FF877E75' } };
        row.getCell(c).alignment = { horizontal: 'center' };
      } else if (p.rows.some(x => x.month === m)) {
        row.getCell(c + 3).value = { formula: `SUM(${ws.getColumn(c).letter}${n}:${ws.getColumn(c + 2).letter}${n})` };
      } else {
        row.getCell(c).value = 'Not submitted';
        ws.mergeCells(n, c, n, c + 3);
        row.getCell(c).font = { italic: true, color: { argb: 'FFA02F24' } };
        row.getCell(c).alignment = { horizontal: 'center' };
      }
    });
    const totals = months.map((_, k) => `${ws.getColumn(7 + k * 4).letter}${n}`);
    row.getCell(4 + months.length * 4).value = totals.length ? { formula: `SUM(${totals.join(',')})` } : 0;
  });

  // Total row: live SUM formulas down each money column
  if (people.length) {
    const last = ws.rowCount;
    const tr = ws.addRow(['', 'Total', '']);
    for (let c = 4; c <= 4 + months.length * 4; c++) {
      const L = ws.getColumn(c).letter;
      tr.getCell(c).value = { formula: `SUM(${L}3:${L}${last})` };
    }
    tr.eachCell({ includeEmpty: true }, cell => {
      cell.font = { bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE6F5F5' } };
      cell.border = { top: { style: 'medium', color: { argb: 'FF156E6E' } } };
    });
  }

  ws.getColumn(1).width = 13; ws.getColumn(2).width = 28; ws.getColumn(3).width = 22;
  for (let c = 4; c <= 4 + months.length * 4; c++) { ws.getColumn(c).width = 13; ws.getColumn(c).numFmt = money; }
  [1, 2].forEach(r => {
    ws.getRow(r).eachCell(cell => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: r === 1 ? 'FF156E6E' : 'FF1D8C8C' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
  });
  ws.getRow(2).height = 30;

  const notes = wb.addWorksheet('Others notes');
  notes.addRow(['Staff ID', 'Name', 'Month', 'Others (৳)', 'What it was for']);
  people.forEach(p => p.rows.filter(r => Number(r.others) > 0 && months.includes(r.month)).forEach(r => notes.addRow([p.empId, p.name, label(r.month), Number(r.others), r.othersNote])));
  notes.getRow(1).font = { bold: true };
  notes.columns.forEach((c, i) => { c.width = [13, 28, 12, 14, 50][i]; });
  notes.getColumn(4).numFmt = money;

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Monthly Cost ${fy}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
