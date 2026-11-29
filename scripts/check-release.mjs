import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const origin = new URL(process.env.PRODUCTION_URL).origin;
const revision = process.env.GITHUB_SHA;
if (!revision || !/^[0-9a-f]{40}$/.test(revision)) throw Error('Missing Git commit to check.');
if (!origin.startsWith('https://')) throw Error('Configure the production site HTTPS URL.');

async function get(path) {
  const response = await fetch(new URL(path, origin), { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw Error(path + ' returned HTTP ' + response.status);
  return response;
}

async function isCurrent() {
  try {
    const marker = await (await get('/release.json?revision=' + revision)).json();
    return marker.revision === revision;
  } catch { return false; }
}

const deadline = Date.now() + 8 * 60_000;
let published = await isCurrent();
while (!published && Date.now() < deadline) {
  await delay(8_000);
  published = await isCurrent();
}
assert.ok(published, 'Vercel did not serve the tested commit at ' + origin + ' before the release timeout.');
assert.match(await (await get('/')).text(), /Billing Replay/);
assert.match(await (await get('/Open%20Billing%20Replay.html?snapshot=published')).text(), /id="workspace"/);
const asset = name => '/api/assets?path=' + encodeURIComponent(name);
const publishedBundle = await (await get(asset('published/snapshot.json'))).json();
const config = JSON.parse(publishedBundle.files['verified/run.json']);
const periods = await (await get('/api/workspace?store=periods&keysOnly=1&key=' + encodeURIComponent(config.month))).json();
assert.ok(periods.entries.some(row => row.store === 'periods' && row.key === config.month), 'Shared workspace missing the published service month.');
const pdf = Object.keys(publishedBundle.hashes).find(key => key.endsWith('.pdf'));
assert.ok(pdf, 'Missing published signed evidence.');
const evidence = await get(asset('October/' + pdf));
assert.equal(evidence.headers.get('content-type')?.split(';')[0], 'application/pdf');
const bytes = Buffer.from(await evidence.arrayBuffer());
assert.equal(bytes.subarray(0,5).toString(), '%PDF-');
const {createHash} = await import('node:crypto');
assert.equal(createHash('sha256').update(bytes).digest('hex'), publishedBundle.hashes[pdf]);
const xlsx = await get('/October%20results/October%20journal%20entries.xlsx');
assert.equal(Buffer.from(await xlsx.arrayBuffer()).readUInt32LE(0), 0x04034b50);
console.log('Verified the released commit, database-backed snapshot, signed evidence, workbook and shared workspace.');
