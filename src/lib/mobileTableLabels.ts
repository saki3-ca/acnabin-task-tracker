/**
 * Phones show tables marked `m-cards` as one stacked card per row (see mobile.css).
 * Each card cell needs its column name, so this copies the header text onto every cell as
 * data-label, and marks the SL, title and buttons cells. Cells that already carry
 * data-label / data-col (set in the component) are left alone. Desktop ignores all of it.
 */
const EMPTY = new Set(['', '—', '-', '–']);

function labelTable(table: HTMLTableElement) {
  const headRow = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!headRow) return;
  const names = Array.from(headRow.cells).map(th => (th.textContent || '').replace(/[↑↓⇅]/g, '').trim());
  // the card heading: the name / particulars column when there is one, else the first real column
  const isSl = (n: string) => /^(sl|sl\.|#|no\.?)$/i.test(n);
  let titleIndex = names.findIndex(n => /^(name|particulars|client name|proposal.*|category)$/i.test(n));
  if (titleIndex < 0) titleIndex = names.findIndex(n => n && !isSl(n));
  for (const body of Array.from(table.tBodies)) {
    for (const tr of Array.from(body.rows)) {
      if (Array.from(tr.cells).some(td => td.colSpan > 1)) continue;
      const titled = Boolean(tr.querySelector(':scope > td[data-col="title"]'));
      Array.from(tr.cells).forEach((td, i) => {
        if (td.hasAttribute('data-col') || (td.hasAttribute('data-label') && !td.hasAttribute('data-auto'))) return;
        const name = names[i] || '';
        const hasControls = Boolean(td.querySelector('button, a, input, select, textarea'));
        if (isSl(name)) return td.setAttribute('data-col', 'sl');
        if ((!name || /^actions?$/i.test(name)) && hasControls) return td.setAttribute('data-col', 'actions');
        if (!titled && i === titleIndex) return td.setAttribute('data-col', 'title');
        td.setAttribute('data-auto', '');
        td.setAttribute('data-label', name);
        const empty = !hasControls && !td.querySelector('img, svg') && EMPTY.has((td.textContent || '').trim());
        if (empty) td.setAttribute('data-empty', 'true');
        else td.removeAttribute('data-empty');
      });
    }
  }
}

export function startMobileTableLabels() {
  if (typeof window === 'undefined' || !('MutationObserver' in window)) return;
  let queued = false;
  const run = () => {
    queued = false;
    document.querySelectorAll<HTMLTableElement>('table.m-cards').forEach(labelTable);
  };
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(run);
  };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
  schedule();
}
