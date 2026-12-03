// ---------------------------------------------------------------------------
// Months and money helpers. The financial year runs July to June (Bangladesh FY).
// ---------------------------------------------------------------------------
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** This month in Dhaka time ('YYYY-MM'), the same clock the database uses to lock future months. */
export const nowMonth = (): string => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const y = parts.find(p => p.type === 'year')?.value;
  const m = parts.find(p => p.type === 'month')?.value;
  if (y && m) return `${y}-${m}`;
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
/** 'YYYY-MM' moved by n months */
export const addMonths = (ym: string, n: number): string => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
/** A month can be filled only once it has ended: December opens on 1 January. */
export const isMonthOpen = (ym: string, current = nowMonth()): boolean => ym < current;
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
export const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/** Only digits and one decimal point (2 places): letters, commas and "Tk" can never be typed in. */
export const cleanAmount = (s: string): string => {
  const raw = s.replace(/[^0-9.]/g, '');
  const [int, ...rest] = raw.split('.');
  const intPart = int.replace(/^0+(?=\d)/, '').slice(0, 8);
  return rest.length ? `${intPart}.${rest.join('').slice(0, 2)}` : intPart;
};
export const withCommas = (s: string): string => {
  if (!s) return '';
  const [int, dec] = s.split('.');
  // Bangladeshi grouping: last three digits, then pairs (1,08,500)
  const g = int.length > 3 ? `${int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${int.slice(-3)}` : int;
  return dec === undefined ? g : `${g}.${dec}`;
};
/** Whether a person is expected to fill a month: someone sent a link only for the months on their links. */
export const expectsMonth = (p: { viaLink?: boolean; months?: string[] }, month: string): boolean =>
  !p.viaLink || (p.months || []).includes(month);
export const amt = (s: string) => (s === '' ? 0 : Number(s) || 0);
