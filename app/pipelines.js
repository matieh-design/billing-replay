'use strict';
(() => {
  const R = globalThis.Replay;
  const feeds = [
    {id:'contracts', title:'Signed contracts', source:'Contract repository', tables:['contract_register','verified/terms'], future:'E-signature webhook and AI extraction', detail:'Upload a PDF to review suggested terms and approve the next-bill calculation locally. A future signature webhook and AI parser can deliver proposed terms and page citations into the same review queue.'},
    {id:'usage', title:'Usage & ownership', source:'Product metering', tables:['product_usage','usage_batch_controls','product_account_mapping'], future:'Usage API and provisioning events', detail:'Receive stable event and workspace IDs, service time, ingestion time and replacement references. Reconcile against independent daily counts and units. Park unowned usage for Product Operations and recalculate true-ups after late arrivals.'},
    {id:'customers', title:'Customer identity', source:'CRM', tables:['salesforce_accounts'], future:'Salesforce change events', detail:'Upsert stable customer, billing and ERP identifiers. Verify uniqueness and retain effective-dated workspace assignments before assigning usage.'},
    {id:'invoices', title:'Invoices & credits', source:'Issued invoice and credit exports', tables:['stripe_invoices','stripe_invoice_lines','stripe_credit_notes','stripe_credit_note_lines'], future:'Read-only NetSuite invoice and credit import', detail:'Billing Operations issues invoices and credits in NetSuite. This pipeline reads Stripe invoice and credit exports. Match each issued amount to the customer, service period and original invoice line.'},
    {id:'ledger', title:'Revenue & balances', source:'ERP', tables:['netsuite_gl_detail','netsuite_opening_balances','netsuite_revenue_plan_detail'], future:'NetSuite transaction and plan sync', detail:'Import posted journals, opening balances and revenue plans by posting period. Match accounting proposals to posted evidence before clearing the close.'}
  ];
  const toHash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), n=>n.toString(16).padStart(2,'0')).join('');
  const fmt = n=>n.toLocaleString('en-US');
  function config(bundle) {
    const conf=JSON.parse(bundle.files['verified/run.json']||'null');
    if(!conf||!/^\d{4}-(0[1-9]|1[0-2])$/.test(conf.month)) throw Error('Supply a valid service month in verified/run.json.');
    R.timestamp(conf.cutoff);
    return conf;
  }
  function inspect(bundle) {
    const conf=config(bundle), data=R.read(bundle);
    const report=R.calculate(data,bundle,conf.month,conf.cutoff);
    const cut=R.timestamp(conf.cutoff);
    const docs=data.contract_register.filter(d=>R.timestamp(d.signed_at)<=cut);
    const terms=new Map(data['verified/terms'].map(t=>[t.document_id,t]));
    const accounts=new Map(data.salesforce_accounts.map(a=>[a.AccountId,a]));
    return {conf,data,report,docs,terms,accounts,bundleHashes:bundle.hashes};
  }
  function inspectDraft(bundle){
    const draft=R.prebill(bundle), advance=draft.scope==='platform';
    const tables=advance?['salesforce_accounts','contract_register','verified/terms','verified/source_counts']:R.prebillSources;
    const data=R.read(bundle,tables),conf={month:draft.month,cutoff:draft.asOf,example:draft.example};
    const c=R.prepare(data,bundle,draft.month,draft.asOf,true,advance);
    const terms=c.terms,accounts=new Map(c.accounts.map(a=>[a.AccountId,a]));
    const monthUsage=c.monthUsage||[],unassigned=c.unassigned||[];
    const workspaces=new Map();
    for(const u of unassigned){
      const w=workspaces.get(u.product_account_id)||{id:u.product_account_id,units:0,ids:[]};
      w.units+=R.integer(u.units);w.ids.push(u.record_id);workspaces.set(w.id,w);
    }
    const report={globalHold:draft.globalHold,controls:draft.controls,workspaceCases:[...workspaces.values()],usageStats:{month:R.sum(monthUsage,r=>R.integer(r.units)),unknown:draft.unknownUnits}};
    return {mode:'draft',draft,conf,data,report,docs:c.contracts,terms,accounts,bundleHashes:bundle.hashes};
  }
  function snapshot(bundle){
    R.provenance(bundle);
    if(bundle.files['verified/run.json'])return inspect(bundle);
    if(bundle.files['draft_run.json'])return inspectDraft(bundle);
    throw Error('Supply a monthly folder with verified/run.json, or a draft folder with draft_run.json.');
  }
  function assertHistory(prior,next){
    if(!prior)return;
    if(Boolean(prior.conf?.example)!==Boolean(next.conf?.example))throw Error('Test and operational snapshots cannot replace one another for the same service period.');
    const present=new Set(next.docs.map(d=>d.document_id));
    const removed=prior.docs.filter(d=>!present.has(d.document_id));
    if(removed.length)throw Error('Previously signed documents are missing: '+removed.map(d=>d.document_id).join(', ')+'. Retain the signed history and supply effective-dated amendments.');
  }
  function assertGood(model) {
    const failed=model.report.controls.filter(c=>c.status==='Hold');
    for(const d of model.docs){
      const t=model.terms.get(d.document_id);
      if(!t||!/^([1-9]\d*)$/.test(t.page)||!t.clause.trim())throw Error('Missing cited page or clause for '+d.document_id+'.');
    }
    if(failed.length)throw Error('Import held. '+failed.slice(0,3).map(c=>c.name+' (expected '+c.expected+', observed '+c.observed+')').join(' / ')+'.');
  }
  async function readFiles(files, folder) {
    const result={files:Object.create(null),hashes:Object.create(null),raw:new Map()};
    for(const file of files){
      let name=folder?file.webkitRelativePath.split('/').slice(1).join('/'):file.name;
      if(!folder){
        if(/\.pdf$/i.test(name))name='contracts/'+name;
        else if(['terms.csv','source_counts.csv','run.json'].includes(name))name='verified/'+name;
      }
      if(!name||!(/\.(pdf|csv|json)$/i.test(name)))continue;
      if(Object.hasOwn(result.files,name)||result.raw.has(name))throw Error('Duplicate file '+name);
      if(/\.pdf$/i.test(name)){result.raw.set(name,file);result.hashes[name]=await toHash(await file.arrayBuffer());}
      else result.files[name]=await file.text();
    }
    return result;
  }
  function replaceFeed(base,patch,feed) {
    const needed=[...feed.tables.map(n=>n+'.csv'),'verified/source_counts.csv','verified/run.json'];
    const missing=needed.filter(name=>!Object.hasOwn(patch.files,name));
    const unexpected=Object.keys(patch.files).filter(name=>!needed.includes(name));
    if(feed.id!=='contracts')unexpected.push(...patch.raw.keys());
    if(missing.length||unexpected.length){
      const names=list=>list.map(path=>path.split('/').pop()).join(', ');
      const problems=[missing.length&&('Missing '+names(missing)+'.'),unexpected.length&&('Remove '+names(unexpected)+'.')];
      throw Error(feed.title+' files. '+problems.filter(Boolean).join(' '));
    }
    const conf=config(base),updated=config(patch);
    if(R.provenance(base)!==R.provenance(patch))throw Error('A feed must have the same source provenance as the active period.');
    if(conf.month!==updated.month||R.timestamp(conf.cutoff)!==R.timestamp(updated.cutoff))throw Error('The feed must match the active service month and cutoff. Import a complete period for a new cutoff.');
    const counts=R.read(patch,['verified/source_counts'])['verified/source_counts'];
    if(new Set(counts.map(c=>c.source)).size!==counts.length)throw Error('Duplicate source count declarations.');
    const priorCounts=R.read(base,['verified/source_counts'])['verified/source_counts'];
    const names=new Set(feed.tables.filter(n=>!n.includes('/')&&n!=='product_usage'));
    for(const name of names)if(!counts.some(c=>c.source===name))throw Error('Missing independent source count for '+name);
    const merged=priorCounts.filter(c=>!names.has(c.source)).concat(counts.filter(c=>names.has(c.source)));
    const bundle={files:{...base.files},hashes:{...base.hashes,...patch.hashes},raw:new Map([...(base.raw||[]),...patch.raw])};
    for(const table of feed.tables)bundle.files[table+'.csv']=patch.files[table+'.csv'];
    bundle.files['verified/source_counts.csv']=R.csv([['source','expected_rows'],...merged.map(c=>[c.source,c.expected_rows])]);
    if(feed.id==='contracts'){
      const docs=R.read(bundle,['contract_register']).contract_register;
      if([...patch.raw.keys()].some(path=>!docs.some(d=>'contracts/'+d.document_filename===path)))throw Error('A selected PDF is missing from the contract register.');
    }
    return bundle;
  }
  // A billing load is the completion of the handoff, not a revision to the signed terms.
  function signedBasis(doc,terms){return JSON.stringify([{...doc,billing_loaded_at:''},terms||null]);}
  function docBasis(d,m){return signedBasis(d,m.terms.get(d.document_id));}
  function amendmentChanges(doc,m){
    const now=m.terms.get(doc.document_id)||{}, prior=m.terms.get(doc.supersedes_document_id)||{};
    const fields={cadence:'Platform billing frequency',annual_usd:'Annual platform fee',invoice_usd:'Base platform fee per invoice',allowance_runs:'Included runs per month',rate_usd:'Overage per excess run',invoice_change_from:'Invoice change starts',catchup_usd:'Catch-up',increment_usd:'Contract increment',final_credit_usd:'Final credit'};
    function display(key,value){
      if(!value)return '—';
      if(key==='allowance_runs')return fmt(Number(value));
      if(key==='rate_usd')return R.usdPerRun(R.rate(value));
      return key.endsWith('_usd')?R.usd(R.cents(value)):value;
    }
    return Object.entries(fields).filter(([k])=>now[k]&&(doc.document_type!=='amendment'||now[k]!==prior[k])).map(([k,name])=>[name,display(k,prior[k]),display(k,now[k])]);
  }
  function resolvedIntake(intake,model){
    // Draft pricing includes locally approved PDFs. Only the source register confirms a completed import.
    return model.data.contract_register.find(d=>d.salesforce_account_id===intake.customer&&d.document_type===intake.kind&&
      d.effective_from===intake.effective&&R.timestamp(d.signed_at)<=R.timestamp(model.conf.cutoff)&&
      model.terms.get(d.document_id)?.pdf_sha256===intake.hash&&intake.hash===model.bundleHashes?.['contracts/'+d.document_filename]&&
      (!intake.approval||R.agreesWithApproval(intake.approval,d,model.terms.get(d.document_id))));
  }
  Object.assign(R,{feeds,inspect,snapshot,assertHistory,assertGood,readFiles,replaceFeed,toHash,signedBasis,docBasis,amendmentChanges,resolvedIntake});
})();
