export function integer(x: unknown): number {
  if (!/^-?\d+$/.test(String(x)) || !Number.isSafeInteger(Number(x))) throw Error('Expected a whole number, received ' + JSON.stringify(x));
  return Number(x);
}
export function scaled(value: unknown, places: number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match || (match[3] || '').length > places) throw Error('Invalid decimal amount ' + JSON.stringify(value));
  return integer(match[1] + match[2] + (match[3] || '').padEnd(places, '0'));
}
export function roundRatio(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) throw Error('Unsafe numeric precision');
  return Math.sign(n) * Number((2n * BigInt(Math.abs(n)) + BigInt(d)) / (2n * BigInt(d)));
}
export function timestamp(value: string): number {
  if (!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw Error('Expected ISO timestamp with UTC offset: ' + value);
  }
  return Date.parse(value);
}
export function cutoffLabel(x: string): string {
  return x.replace('T', ' ').replace(/(\d\d:\d\d):00(?=Z|[+-])/, '$1').replace(/Z$/, ' UTC').replace(/([+-]\d\d:\d\d)$/, ' UTC$1');
}
export function day(x: string): number {
  const s = String(x).slice(0, 10), n = Date.parse(s + 'T00:00:00Z');
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 10) !== s) throw Error('Invalid service date ' + x);
  return n / 86400000;
}
export const iso = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);
export function addMonth(n: number, count: number): number {
  const d = new Date(n * 86400000), dom = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + count);
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(dom, end));
  return d.getTime() / 86400000;
}
export const cents = (value: unknown) => scaled(value, 2);
export const rate = (value: unknown) => scaled(value, 6);
const dollars = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD'});
const priceFormat = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6});
export const usd = (n: number) => dollars.format(n / 100);
export const usdPerRun = (millionths: number) => priceFormat.format(millionths / 1e6);
export function sum<T>(items: T[], value: (item: T) => number) { return items.reduce((n, item) => n + value(item), 0); }
