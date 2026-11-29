'use strict';
const assert=require('node:assert/strict');

// Shared by both the local browser command and the CI end-to-end check.
async function checkViews(page,origin,s) {
  const workspace=origin+'/workspace?snapshot=published';
  page.setDefaultTimeout(8000);
  await page.goto(workspace+'#summary');
  await page.locator('.period-summary').waitFor();
  assert.ok(await page.locator('#publishedSnapshot').isVisible());
  assert.ok(await page.locator('#period').isDisabled());

  await page.locator('.ops-nav a[href="#actions"]').click();
  const actions=page.getByRole('table',{name:'Open actions'});
  await actions.waitFor();
  for(const group of ['Billing and close','All']){
    const filter=page.locator('[data-action-filter="'+group+'"]');await filter.first().click();
    assert.equal(await filter.first().getAttribute('aria-pressed'),'true');
  }
  await page.locator('.ops-nav a[href="#usage"]').click();
  const search=page.getByLabel('Account owner, customer or workspace',{exact:true});
  await search.fill(s.workspace);
  const account=page.locator('.usage-account').filter({hasText:s.name});
  await account.waitFor();await account.getByRole('button').click();
  const points=page.locator('.usage-account-detail:visible figure [data-date][data-runs]');
  assert.equal(await points.count(),s.days);
  assert.equal((await points.evaluateAll(nodes=>nodes.reduce((n,node)=>n+Number(node.dataset.runs),0))),s.days*s.dailyUnits);
  await search.fill('no such workspace');
  await page.getByRole('button',{name:'Clear search'}).click();
  assert.equal(await search.inputValue(),'');

  await page.setViewportSize({width:375,height:812});
  await page.locator('.ops-nav a[href="#billing"]').click();
  await page.locator('#billingFilterToggle').click();await page.locator('#billingSearch').fill(s.name);
  await page.locator('#billingSort').selectOption('diff:asc');await page.locator('#billingFilterToggle').click();
  const variance=page.locator('#billingComparison .billing-line:visible').first();
  await variance.waitFor();await variance.locator('button[data-billing-row]').press('Enter');
  await page.locator('#billingComparison .billing-detail:visible').waitFor();
  await page.locator('.ops-nav a[href="#contracts"]').click();
  await page.locator('main h1').filter({hasText:'Contracts'}).waitFor();
  await page.goto(workspace+'#close/customer/'+s.ns+'-U?period='+s.month);
  await page.locator('.case-paper').waitFor();await page.locator('#downloadJournalWorkbook').waitFor();
  await page.setViewportSize({width:375,height:812});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const noScript=await page.context().browser().newPage({javaScriptEnabled:false,viewport:{width:375,height:812}});
  await noScript.goto(origin);
  await noScript.getByRole('link',{name:'Open workspace',exact:true}).first().waitFor();
  assert.ok(await noScript.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await noScript.close();
  await page.goto(origin+'/#contracts');
  await page.locator('#contracts').waitFor();
  await page.locator('#usage').scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>scrollY>0);
}
module.exports={checkViews};
