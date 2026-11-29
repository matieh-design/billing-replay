'use strict';
const assert = require('node:assert/strict');
const {createHash, randomBytes} = require('node:crypto');
const {promises: fs} = require('node:fs');
const os=require('node:os'),path = require('node:path');
const {Client} = require('pg');
const {chromium} = require('playwright');
const {scenario,writeScenario,pdf}=require('./scenario.cjs');
const {checkViews}=require('./ui.cjs');

async function firstPeriod(browser,origin,folder,period) {
  const page=await browser.newPage();
  try {
    await page.goto(origin+'/workspace?snapshot=published#summary');
    await page.getByText('No close has been published for this workspace yet.').waitFor();
    await page.getByRole('button',{name:'Retry connection'}).waitFor();
    await page.goto(origin+'/workspace#settings');
    await page.locator('#snapshotForm input').setInputFiles(folder);
    await page.getByRole('button',{name:'Validate folder'}).click();
    await page.getByRole('button',{name:'Apply snapshot'}).click();
    await page.locator('.period-summary').waitFor();
    assert.equal(await page.locator('#period').inputValue(),period.month);
    await page.reload();
    await page.locator('.period-summary').waitFor();
    assert.equal(await page.locator('#period').inputValue(),period.month);
    assert.equal((await fetch(origin+'/api/assets?path=published%2Fsnapshot.json')).status,404);
  } finally { await page.close(); }
}

async function exercise(browser,origin,fixture,s,next){
  const published=await browser.newPage(), first=await browser.newPage();
  const errors=[];
  for (const p of [published,first]) p.on('pageerror',e=>errors.push(e.message));
  await checkViews(published,origin,s);
  const readAsset=async name=>fetch(origin+'/api/assets?path='+encodeURIComponent(name));
  assert.equal((await readAsset('published/snapshot.json')).status,200);
  assert.equal((await readAsset('unknown-file.pdf')).status,404);
  await first.goto(origin+'/workspace#settings');
  await first.locator('#snapshotForm input').setInputFiles(fixture);
  await first.locator('#snapshotForm button').click();await first.locator('#acceptImport').click();
  await first.getByRole('status').filter({hasText:'applied'}).waitFor();
  assert.equal(await first.locator('#period').inputValue(),next.month);
  const second=await browser.newPage();second.on('pageerror',e=>errors.push(e.message));
  await second.goto(origin+'/workspace#billing?period='+next.month);
  const variance=second.locator('#billingComparison tr.billing-line:visible').filter({hasText:next.name}).first();
  await variance.waitFor();assert.ok((await variance.innerText()).includes((Math.abs(next.issuedUsage-next.expectedUsage)/100).toFixed(2)));

  await second.locator('.ops-nav a[href="#close"]').click();
  const [book] = await Promise.all([second.waitForEvent('download'),second.locator('#downloadJournalWorkbook').click()]);
  assert.equal(book.suggestedFilename(), next.month+'-journal-entries.xlsx');
  const zip=await require('../app/vendor/jszip.min.js').loadAsync(await fs.readFile(await book.path()));
  const journal=await zip.file('xl/worksheets/sheet1.xml').async('string');
  const exported=await second.evaluate(xml=>{
    const sheet=new DOMParser().parseFromString(xml,'application/xml');
    const cell=(ref,tag)=>sheet.querySelector('[r="'+ref+'"]').getElementsByTagNameNS('*',tag)[0].textContent;
    return {finding:cell('A5','t'),amount:Number(cell('F5','v')),revenue:Number(cell('G5','v')),formula:cell('F5','f')};
  },journal);
  assert.equal(exported.finding,next.ns+'-U');
  const delta=(next.expectedUsage-next.issuedUsage)/100;
  assert.equal(exported.amount,Math.abs(delta));assert.equal(exported.revenue,delta);assert.match(exported.formula,/Support/);
  const support=await zip.file('xl/worksheets/sheet2.xml').async('string');
  assert.ok(support.includes(next.order));assert.match(support,/<x:f>/);
  const file='contracts/'+next.order+'.pdf';
  const observedHash=await second.evaluate(async({month,file})=>{
    const {record}=await Replay.workspace(month);
    const bytes=await record.bundle.raw.get(file).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
  },{month:next.month,file});
  assert.equal(observedHash,createHash('sha256').update(next.documents.get(file)).digest('hex'));

  await first.locator('.ops-nav a[href="#contracts"]').click();
  const u=first.locator('form:has(input[name="pdf"])');
  const upload=first.getByText('Upload a signed PDF',{exact:true}).first();await upload.click();
  const amount='49.75', amended='AM-QA-NEW';
  const bytes=pdf(['Amendment ID: '+amended,'Original order: '+next.order,'Customer: '+next.name,
    'Signed on: 2020-01-02','Effective date: '+next.next,'The monthly platform fee is USD '+amount+'.']);
  await u.locator('input[name="pdf"]').setInputFiles({name:'amendment.pdf',mimeType:'application/pdf',buffer:bytes});
  await u.locator('button[type="submit"],button:not([type])').first().click();
  await first.locator('#amendmentReview').waitFor();
  assert.equal(await first.locator('[name="fee"]').inputValue(),amount);
  await first.locator('#signedPage').waitFor();
  await first.locator('[name="reviewer"]').fill('QA reviewer');await first.locator('[name="confirm"]').check();
  await first.locator('#approveAmendment').click();
  await first.getByRole('link',{name:'View in Billing'}).click();
  assert.ok((await first.locator('.bill-impact').innerText()).includes(amount));
  await published.goto(origin+'/workspace?snapshot=published#summary');
  await published.locator('#publishedSnapshot').waitFor();
  assert.equal(await published.locator('#period option[value="'+next.month+'"]').count(),0);
  assert.deepEqual(errors,[]);
}

async function main(){
  const uri=process.env.TEST_DATABASE_URL;
  if(!uri)throw Error('Configure TEST_DATABASE_URL for the isolated browser test.');
  const {createAppServer}=require('../server/dev.ts');
  const {database}=require('../server/storage.ts');
  const {migrate}=require('../db/migrate.cjs');
  const {archiveFiles}=require('../scripts/assets.cjs');
  const admin=new Client({connectionString:uri});
  const schema='br_browser_'+randomBytes(8).toString('hex'),temp=await fs.mkdtemp(path.join(os.tmpdir(),'billing-qa-'));
  let browser,server,pool;
  await admin.connect();
  try {
    await admin.query('CREATE SCHEMA '+schema);
    const url=new URL(uri);url.searchParams.set('options','-c search_path='+schema);process.env.DATABASE_URL=url.href;
    const s=scenario('2026-10'), next=scenario('2026-11');
    const folder=path.join(temp,'import');writeScenario(folder,next);
    pool=database();
    const client=await pool.connect();
    try { await migrate(client); } finally { client.release(); }
    server=createAppServer();await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    browser=await chromium.launch({channel:process.env.BILLING_BROWSER_CHANNEL||'chrome'});
    const origin='http://127.0.0.1:'+server.address().port;
    const firstFolder=path.join(temp,'first');writeScenario(firstFolder,s);
    await firstPeriod(browser,origin,firstFolder,s);
    const assets=new Map([['published/snapshot.json',Buffer.from(JSON.stringify(s.bundle))]]);
    for(const [file,contents] of [...Object.entries(s.bundle.files),...s.documents])assets.set('October/'+file,Buffer.from(contents));
    const archiveClient=await pool.connect();
    try { await archiveFiles(archiveClient,assets); } finally { archiveClient.release(); }
    await exercise(browser,origin,folder,s,next);
    console.log('Verified hosted views, shared import, evidence, workbook formulas, amendment approval and immutable published period.');
  }finally{
    if(browser)await browser.close();
    if(server?.listening)await new Promise(resolve=>server.close(resolve));
    if(pool)await pool.end();
    try{await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}finally{await admin.end();await fs.rm(temp,{recursive:true,force:true});}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
