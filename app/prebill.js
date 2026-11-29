'use strict';
(() => {
  const R=globalThis.Replay;
  const prebillSources=['salesforce_accounts','contract_register','product_account_mapping','product_usage','usage_batch_controls','verified/terms','verified/decisions','verified/source_counts'];
  const columns='line_id document_id state customer_id kind service_start service_end_exclusive quantity unit_usd amount_usd recorded_at'.split(' ');
  function records(csv,fields){
    if(typeof csv!=='string')throw Error('Missing CSV with columns '+fields.join(', '));
    const [head,...body]=R.parseCSV(csv);
    if(!head||fields.some(k=>!head.includes(k))||new Set(head).size!==head.length)throw Error('Expected CSV columns '+fields.join(', '));
    return body.filter(r=>r.length!==1||r[0]!=='').map((r,i)=>{
      if(r.length!==head.length)throw Error('Wrong number of columns on record '+(i+2));
      return Object.fromEntries(head.map((k,j)=>[k,r[j]]));
    });
  }
  function prebill(bundle){
    R.provenance(bundle);
    const config=JSON.parse(bundle.files['draft_run.json']||'null');
    if(!config||!/^\d{4}-\d\d$/.test(config.service_month)||config.complete_snapshot!==true)throw Error('Supply a complete draft snapshot with its service month, as-of timestamp, and independent line count.');
    const scope=config.scope||'all';
    if(!['all','platform'].includes(scope))throw Error('Choose all charges or platform for an advance billing run.');
    const advance=scope==='platform';
    const sources=advance?['salesforce_accounts','contract_register','verified/terms','verified/source_counts']:prebillSources;
    const data=R.read(bundle,sources),c=R.prepare(data,bundle,config.service_month,config.as_of,true,advance);
    const lines=records(bundle.files['billing_lines.csv'],columns);
    const fail=(name,expected,observed)=>{if(expected!==observed)c.control.push({name,expected,observed,status:'Hold',source:'Draft input controls'});};
    if(!advance&&R.day(config.as_of)<c.end-1)throw Error('A full service-month check requires a cutoff on or after the last service day.');
    fail('Draft export line count',R.integer(config.expected_line_count),lines.length);
    fail('Distinct bill line IDs',lines.length,new Set(lines.map(x=>x.line_id)).size);
    fail('Distinct Stripe customer IDs',c.accounts.length,new Set(c.accounts.map(a=>a.StripeCustomerId__c).filter(Boolean)).size);
    const documents=new Map(),groups=new Map(),accounts=new Set(c.accounts.map(a=>a.StripeCustomerId__c));
    const key=(id,kind,start,end)=>JSON.stringify([id,kind,start,end]);
    for(const l of lines){
      if(advance&&!['platform','upgrade'].includes(l.kind))throw Error('An advance platform snapshot must contain only platform and upgrade lines.');
      if(!l.line_id||!l.document_id||!accounts.has(l.customer_id)||!['draft','issued'].includes(l.state)||!['usage','platform','upgrade','concession'].includes(l.kind))throw Error('Unrecognized document, customer, state or product on line '+l.line_id);
      if(R.timestamp(l.recorded_at)>c.asof||R.day(l.service_start)>=R.day(l.service_end_exclusive))throw Error('Invalid interval or future evidence on '+l.line_id);
      const prior=documents.get(l.document_id),identity=l.customer_id+' / '+l.state;
      if(prior&&prior!==identity)throw Error('Inconsistent customer or state within '+l.document_id);
      documents.set(l.document_id,identity);
      const quantity=R.integer(l.quantity),unit=R.rate(l.unit_usd),amount=R.cents(l.amount_usd);
      if(quantity<0||(l.kind!=='concession'&&(unit<0||amount<0))||(l.kind==='concession'&&amount>0))throw Error('Invalid line sign on '+l.line_id);
      if(R.roundRatio(quantity*unit,10000)!==amount)throw Error('Quantity times unit price does not tie to amount on '+l.line_id);
      if(R.day(l.service_start)>=c.end||R.day(l.service_end_exclusive)<=c.start)continue;
      const k=key(l.customer_id,l.kind,l.service_start,l.service_end_exclusive);
      if(!groups.has(k))groups.set(k,[]);groups.get(k).push(l);
    }
    const rows=[],heldCustomers=new Set();
    for(const a of c.accounts){
      const sf=a.AccountId,sc=a.StripeCustomerId__c,{docs,bases,base,valid}=R.signedTerms(c,bundle,sf);
      const {units,outsideUsage,usageReview}=R.usageInTerm(c.grouped.get(sf)||[],bases);
      const contracts=docs.map(d=>d.document_id);
      const add=(kind,start,end,amount,quantity=null,price=null,hold='')=>{
        const k=key(sc,kind,start,end),matches=groups.get(k)||[];groups.delete(k);
        const actual=R.sum(matches,l=>R.cents(l.amount_usd)),difference=amount===null?null:amount-actual;
        const observedQty=R.sum(matches,x=>R.integer(x.quantity)),wrongPrice=price!==null&&matches.some(x=>R.rate(x.unit_usd)!==price);
        const reasons=[];
        if(hold)reasons.push(hold);
        else {
          if(!matches.length&&amount!==0)reasons.push('Missing charge');
          if(wrongPrice)reasons.push('Unit price mismatch');
          if(quantity!==null&&matches.length&&quantity!==observedQty)reasons.push('Quantity mismatch');
          if(difference&&!reasons.length)reasons.push('Amount mismatch');
        }
        if(kind==='usage'&&usageReview)reasons.push(usageReview);
        const state=hold?'Investigate':reasons.length?'Review':matches.some(l=>l.state==='draft')?'Draft matches':matches.length?'Already issued':'Nothing due';
        const row={sf,sc,ns:a.NetSuiteCustomerInternalId__c,name:a.AccountName,kind,start,end,expected:amount,actual,difference,quantity,price,observedQty,actualRates:[...new Set(matches.map(x=>x.unit_usd))],status:state,reasons,contracts,lines:matches,review:reasons.length>0};
        if(kind==='usage'&&usageReview)Object.assign(row,{usageReview,outsideUsage});
        rows.push(row);
      };
      if(!valid){
        if(docs.length||usageReview||!c.contracts.some(x=>x.salesforce_account_id===sf)){
          heldCustomers.add(sc);
          add(usageReview?'usage':'contract',R.iso(c.start),R.iso(c.end),null,null,null,'Signed terms or active base agreement require verification.');
        }
        continue;
      }
      const schedule=R.platformObligations(docs,base,c.start,c.end),heldSlot=schedule.find(slot=>slot.hold);
      if(heldSlot){
        const observed=[...groups.values()].map(lines=>lines[0]).filter(l=>l.customer_id===sc&&['platform','upgrade'].includes(l.kind));
        for(const l of observed)add(l.kind,l.service_start,l.service_end_exclusive,null,null,null,heldSlot.hold);
        if(!observed.length)add('platform',R.iso(c.start),R.iso(c.end),null,null,null,heldSlot.hold);
      } else {
        for(const slot of schedule)add(slot.kind,slot.start,slot.end,slot.amount,1,slot.amount*10000);
      }
      if(advance)continue;
      const mapped=c.maps.some(x=>x.salesforce_account_id===sf&&R.day(x.effective_from)<c.end&&(!x.effective_to||R.day(x.effective_to)>c.start));
      const {allowance,price,multiplePrices}=R.usageTerms(docs,base,c.start,c.end);
      const reason=!mapped?'Verify workspace ownership.':multiplePrices?'Verify mid-month rate allocation.':'';
      add('usage',R.iso(c.start),R.iso(c.end),reason?null:R.overage(units,allowance,price),Math.max(0,units-allowance),price,reason);
      const concession=R.sum(c.decisions.filter(x=>x.account_id===sf&&x.type==='approved'),x=>R.cents(x.amount_usd));
      if(concession)add('concession',R.iso(c.start),R.iso(c.end),-concession);
    }
    for(const unmatched of groups.values()){
      const first=unmatched[0],a=c.accounts.find(a=>a.StripeCustomerId__c===first.customer_id);
      const actual=R.sum(unmatched,l=>R.cents(l.amount_usd)),held=heldCustomers.has(first.customer_id);
      rows.push({sf:a.AccountId,ns:a.NetSuiteCustomerInternalId__c,sc:first.customer_id,name:a.AccountName,kind:first.kind,start:first.service_start,end:first.service_end_exclusive,expected:held?null:0,actual,difference:held?null:-actual,quantity:null,price:null,actualRates:[],lines:unmatched,contracts:[],review:true,status:held?'Investigate':'Review',reasons:[held?'Verify signed terms before assessing this charge.':'Unexpected charge or service interval']});
    }
    const globalHold=c.control.some(x=>x.status==='Hold');
    return {scope,month:config.service_month,asOf:config.as_of,example:config.example===true,rows,filenames:Object.fromEntries(c.contracts.map(d=>[d.document_id,d.document_filename])),controls:c.control,warnings:c.warnings,globalHold,unassigned:c.unassigned,accounts:c.accounts.length,
      gross:globalHold?null:R.sum(rows.filter(x=>x.difference!==null),x=>Math.abs(x.difference)),
      reviewedCustomers:new Set(rows.filter(x=>x.status==='Review').map(x=>x.sf)).size,
      unknownUnits:R.sum(c.unassigned,x=>R.integer(x.units))};
  }
  const print=n=>n==null?'':(n/100).toFixed(2);
  function draftCSV(p){
    return [['Service month','As of','Source','Control status','Customer','Salesforce ID','Component','Start','End exclusive','Expected USD','Snapshot USD','Difference USD','Finding','Reason','Signed documents','Bill lines'],...p.rows.map(r=>[p.month,p.asOf,p.example?'Test snapshot':'Imported snapshot',p.globalHold?'HOLD':p.scope==='platform'?'Passed · platform only':'Passed',r.name,r.sf,r.kind,r.start,r.end,print(r.expected),print(r.actual),print(r.difference),r.status,r.reasons.join(' / '),r.contracts.join(', '),r.lines.map(l=>l.document_id+' / '+l.line_id).join(', ')])];
  }
  Object.assign(R,{prebill,draftCSV,records,prebillSources});
})();
