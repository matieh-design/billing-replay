import { pageURL } from './navigation';
import './input';
import './controls';
import './close';
import './landing-reader';
import './tape-surface';
import './landing-scroll';
import { publishedAsset, readPublishedClose, type PublishedBundle } from './published';

interface Charge {
  id: string;
  name: string;
  type: string;
  diff: number;
  expected: number;
  actual: number;
  price: number;
  units: number;
  allowance: number;
  held: boolean;
  revenueSupport?: {
    allowanceTerms: {from: string; through: string; runs: number}[];
    platformFees: {amount: number; cadence: string}[];
    excessRuns: number;
    originalAllowance?: number;
  };
  links: {path: string; page: number}[];
  refs: {table: string; ids: string[]}[];
}
type Sources = Record<string, Record<string, string>[]>;
interface CloseEngine {
  read(bundle: PublishedBundle): Sources;
  calculate(data: Sources, bundle: PublishedBundle, month: string, cutoff: string): {rows: Charge[]};
  usd(cents: number): string;
  usdPerRun(rate: number): string;
}

async function showPublishedWorkpaper() {
  const {Replay: engine} = globalThis as unknown as {Replay: CloseEngine};
  const {bundle, month, conf} = await readPublishedClose();
  const data = engine.read(bundle);
  const {rows} = engine.calculate(data, bundle, month, conf.cutoff);
  // The featured workpaper is an overcharge caused by a mid-period allowance change.
  const charge = rows.find(row => row.type === 'Usage' && !row.held && row.diff < 0 &&
    row.revenueSupport?.allowanceTerms.length && row.revenueSupport.originalAllowance !== undefined);
  if (!charge?.revenueSupport) return;
  const {allowanceTerms, platformFees, excessRuns} = charge.revenueSupport;
  const amendment = charge.links.filter(link => link.path.startsWith('contracts/')).at(-1);
  if (!amendment) return;
  const lastTerm = allowanceTerms.at(-1)!;
  const period = new Date(month + '-01T00:00:00Z').toLocaleDateString('en-US', {month: 'long', year: 'numeric', timeZone: 'UTC'});
  const day = new Date(lastTerm.from + 'T00:00:00Z').toLocaleDateString('en-US', {month: 'long', day: 'numeric', timeZone: 'UTC'});
  const runs = (n: number) => n.toLocaleString('en-US');
  const fee = platformFees[0];
  const subscription = fee ? 'The ' + engine.usd(fee.amount) + (fee.cadence === 'annual' ? ' annual' : ' monthly') + ' platform fee' : 'The platform fee';
  const invoiceIds = charge.refs.find(ref => ref.table === 'stripe_invoices')?.ids ?? [];
  const invoice = invoiceIds.length === 1 ? data.stripe_invoices.find(header => header.id === invoiceIds[0])?.number : undefined;

  const reader = document.getElementById('workpapers')!;
  reader.querySelector('.proof-period')!.textContent = charge.name + ' · Published ' + period + ' close';
  const jump = (section: string) => pageURL('/workspace') + '?snapshot=published#' + section + '/customer/' + encodeURIComponent(charge.id) + '?period=' + month;
  reader.querySelector<HTMLAnchorElement>('.proof-link')!.href = jump('billing');
  reader.querySelector<HTMLAnchorElement>('.proof-destinations .proof-source')!.href = jump('close');

  function fill(id: string, value: string, unit: string, body: string, path: string, label: string) {
    const panel = document.getElementById(id)!;
    panel.querySelector('.proof-number')!.textContent = value;
    panel.querySelector('.proof-unit')!.textContent = unit;
    panel.querySelector('.proof-detail p')!.textContent = body;
    const source = panel.querySelector<HTMLAnchorElement>('.proof-source')!;
    source.href = path;
    source.textContent = label;
  }
  fill('proof-contract', runs(lastTerm.runs), 'Monthly runs included from ' + day,
    subscription + ' included ' + runs(allowanceTerms[0].runs) + ' runs per month before the amendment. Weighted by service days, the period included ' + runs(charge.allowance) + ' runs.',
    publishedAsset('October/' + amendment.path) + '#page=' + amendment.page, 'Signed amendment (PDF)');
  fill('proof-usage', engine.usd(charge.expected), 'Expected usage overage',
    'The meter recorded ' + runs(charge.units) + ' runs. The ' + runs(excessRuns) + ' runs above the allowance cost ' + engine.usdPerRun(charge.price) + ' each.',
    publishedAsset('October/product_usage.csv'), 'Meter records (CSV)');
  fill('proof-invoice', engine.usd(-charge.diff), 'Proposed credit against the issued invoice',
    (invoice ? 'Invoice ' + invoice + ' charged ' : 'The issued charge was ') + engine.usd(charge.actual) + '. Applying the signed allowance brings usage to ' + engine.usd(charge.expected) + '.',
    publishedAsset('October/stripe_invoice_lines.csv'), 'Issued invoice lines (CSV)');
}

showPublishedWorkpaper().catch(() => {
  document.querySelector('.proof-period')!.textContent = 'Published figures are unavailable. Open the workpapers to retry.';
});
