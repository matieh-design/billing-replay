'use strict';
(() => {
  const R=globalThis.Replay;
  const amount='(?:USD\\s*|\\$)\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)';
  const date='(\\d{4}-\\d{2}-\\d{2}|[A-Z][a-z]{2,8}\\s+\\d{1,2},?\\s+\\d{4})';
  const fields=[
    ['document','Amendment ID',/\bamendment\s*(?:ID|number|no\.?)\s*[:#]?\s*([\w][\w.-]*)/i],
    ['signed','Signed date',new RegExp('(?:signed on|date signed|signed|executed)\\s*:?\\s*'+date,'i')],
    ['effective','Effective date',new RegExp('(?:effective date|effective from|effective)\\s*:?\\s*'+date,'i')],
    ['until','Last day of change',new RegExp('(?:valid through|applies through|effective through|through|expires(?: on)?|ends on)\\s*:?\\s*'+date,'i')],
    ['fee','Recurring platform invoice',new RegExp('(?:monthly|annual|recurring) platform (?:invoice|fee|charge|price)s?[^.;]{0,35}?(?:from '+amount+'\\s+to\\s+'+amount+'|(?:is|are|of|to|:)\\s*'+amount+')','i')],
    ['allowance','Included runs per month',/\b(?:included (?:workflow[- ]?)?runs|(?:monthly )?(?:usage |run )?allowance)\b.{0,40}?(?:from\s+[\d,]+\s+to\s+|(?:to|of|is|:)\s*)([\d,]+)/i],
    ['rate','Overage per run',new RegExp('(?:overage|excess)(?: unit)?(?: rate| price)?[^.;]{0,30}?(?:from '+amount+'\\s+to\\s+'+amount+'|(?:is|of|to|:)\\s*'+amount+')','i')]
  ];
  function dateValue(value){
    if(!value)return '';
    const text=value.replace(',','');
    if(/^\d{4}-/.test(text)){try{R.day(text);return text;}catch{return '';}}
    const parts=text.split(/\s+/),months='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
    const month=months.indexOf(parts[0].slice(0,3).toLowerCase())+1;
    if(!month)return '';
    const iso=parts[2]+'-'+String(month).padStart(2,'0')+'-'+parts[1].padStart(2,'0');
    try{R.day(iso);return iso;}catch{return '';}
  }
  function extractTerms(pages,model){
    const found={},quotes={};
    const text=pages.join('\n');
    for(const [key,,pattern] of fields){
      const candidates=[];
      for(const [index,page] of pages.entries()){
        const flow=page.replace(/\s+/g,' ');
        for(const m of flow.matchAll(new RegExp(pattern.source,'gi'))){
          let value=(m[2]||m[3]||m[1]).trim().replace(/\.$/,'');
          if(['effective','signed','until'].includes(key))value=dateValue(value);
          else if(['fee','allowance','rate'].includes(key))value=value.replace(/,/g,'');
          if(value)candidates.push({value,page:index+1,text:m[0]});
        }
      }
      if(candidates.length&&new Set(candidates.map(c=>c.value)).size===1){
        found[key]=candidates[0].value;quotes[key]=candidates[0];
      }
    }
    if(!found.document){
      const match=text.match(/\bAM-[A-Z0-9]+(?:-[A-Z0-9]+)+\b/i);
      if(match){found.document=match[0];quotes.document={page:pages.findIndex(p=>p.includes(match[0]))+1,text:match[0]};}
    }
    const mentions=value=>text.toLowerCase().includes(value.toLowerCase());
    const orders=model.docs.filter(d=>d.document_type==='order_form'&&new RegExp('(?:^|[^a-zA-Z0-9-])'+d.document_id.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:$|[^a-zA-Z0-9-])','i').test(text));
    const customers=[...model.accounts.values()].filter(a=>mentions(a.AccountName));
    if(orders.length===1)found.parent=orders[0].document_id;
    if(customers.length===1)found.customer=customers[0].AccountId;
    else if(orders.length===1)found.customer=orders[0].salesforce_account_id;
    const datedLimit=/\b(?:until|temporar(?:y|ily)|expires?|reverts?|resumes?|only (?:during|for)|(?:january|february|march|april|may|june|july|august|september|october|november|december) only|for (?:one|two|three|\d+) months?)\b/i.test(text);
    const complex=(datedLimit&&!found.until)||/\b(?:then increases|then decreases|steps? up|stepped|tiers?|phase (?:two|2)|second increase|first (?:three|six|\d+) months|thereafter.{0,30}(?:USD|\$))\b/i.test(text)||/\b(?:catch[- ]?up|tiered|tier pricing|prorat(?:e|ed|ion)|retroactive repricing|one[- ]time (?:fee|credit)|final (?:invoice )?credit|changes? (?:the )?(?:billing )?(?:cadence|frequency)|(?:quarterly|semiannual) billing)\b/i.test(text);
    const feeCadence=quotes.fee?.text.match(/\b(monthly|annual)\b/i)?.[1]?.toLowerCase()||'';
    return {found,quotes,complex,feeCadence,example:/fictional judge example|test document\.\s*no legal effect/i.test(text)};
  }

  function calculateChange(model,item,values,history){
    if(model.report.globalHold)throw Error('Resolve the source controls before pricing an amendment.');
    if(item.extraction?.complex)throw Error('This document contains additional billing mechanics. Use the reviewed contract feed for the complete schedule.');
    const account=model.accounts.get(values.customer);
    const base=model.docs.find(d=>d.document_id===values.parent&&d.document_type==='order_form');
    if(!account||!base||base.salesforce_account_id!==values.customer)throw Error('Select the signed order for this customer.');
    if(item.extraction?.found.customer&&item.extraction.found.customer!==values.customer)throw Error('The selected customer differs from the customer identified in the PDF.');
    if(item.extraction?.found.parent&&item.extraction.found.parent!==base.document_id)throw Error('The selected order differs from the order identified in the PDF.');
    if(!/^[\w][\w.\/-]{0,95}$/.test(values.document))throw Error('Enter the amendment ID from the signed document.');
    if(model.docs.some(d=>d.document_id===values.document)||history.some(i=>i.hash!==item.hash&&i.approval?.values.document===values.document&&(!i.approval.example||model.conf.example)))throw Error('This amendment ID already has a signed record.');
    const effective=R.day(values.effective),signed=R.day(values.signed),baseEnd=R.day(base.effective_to);
    const end=values.until?R.day(values.until)+1:baseEnd;
    if(end>baseEnd||end<=effective)throw Error('The amended interval must end after its effective date and within the original order.');
    if(effective<R.day(base.effective_from)||effective>=end)throw Error('The effective date must fall inside the signed order term.');
    if(signed>R.day(new Date().toISOString()))throw Error('The signature date is in the future.');
    const terms={invoice_usd:values.fee,invoice_change_from:values.fee?values.effective:'',allowance_runs:values.allowance,rate_usd:values.rate};
    if(!values.fee&&!values.allowance&&!values.rate)throw Error('Enter at least one changed billing term.');
    for(const [key,parse] of [['fee',R.cents],['allowance',R.integer],['rate',R.rate]])if(values[key]&&parse(values[key])<0)throw Error('Billing terms must be zero or positive.');
    if(!values.clause.trim()||!Number.isInteger(Number(values.page))||Number(values.page)<1||Number(values.page)>item.pageCount)throw Error('Enter a page in this PDF and a clause or section reference.');
    const baseTerms=model.terms.get(base.document_id);
    if(!baseTerms||model.bundleHashes['contracts/'+base.document_filename]!==baseTerms.pdf_sha256)throw Error('Verify the original order and its signed terms before pricing.');
    if(values.fee&&item.extraction?.feeCadence&&item.extraction.feeCadence!==baseTerms.cadence)throw Error('Invoice frequency differs from the signed order. Review the full schedule in the contract feed.');
    const docs=model.docs.filter(d=>d.contract_id===base.contract_id&&d.salesforce_account_id===values.customer).map(d=>({...d,terms:model.terms.get(d.document_id)}));
    const approved=history.filter(i=>i.hash!==item.hash&&i.approval?.values.parent===values.parent&&i.approval.values.customer===values.customer&&(!i.approval.example||item.extraction?.example||model.conf.example));
    for(const old of approved)if(!docs.some(d=>d.document_id===old.approval.doc.document_id))docs.push(old.approval.doc);
    Object.assign(terms,{document_id:values.document,effective_from:values.effective,effective_to:R.iso(end),pdf_sha256:item.hash,page:String(values.page),clause:values.clause});
    const doc={document_filename:item.hash+'.pdf',signed_at:values.signed+'T23:59:59Z',billing_loaded_at:'',document_type:'amendment',document_id:values.document,contract_id:base.contract_id,salesforce_account_id:values.customer,effective_from:values.effective,effective_to:R.iso(end),supersedes_document_id:base.document_id,terms};
    const sort=(a,b)=>a.effective_from.localeCompare(b.effective_from)||Number(a.document_type==='amendment')-Number(b.document_type==='amendment');
    if(docs.some(d=>d.document_type==='amendment'&&d.effective_from===doc.effective_from&&['invoice_usd','allowance_runs','rate_usd'].some(k=>terms[k]!==''&&d.terms[k]!==undefined&&d.terms[k]!=='')))throw Error('Two amendments change the same term on the same date. Review their precedence in the contract feed.');
    docs.sort(sort);const after=[...docs,doc].sort(sort),baseDoc=docs.find(d=>d.document_id===base.document_id);
    const lines=[];
    const alreadyBilled=(type,start,finish)=>{
      if(model.draft)return model.draft.rows.some(r=>r.sc===account.StripeCustomerId__c&&r.kind===type&&r.start===start&&r.end===finish&&r.lines.some(l=>l.state==='issued'));
      const headers=new Set(model.data.stripe_invoices.filter(h=>h.customer_id===account.StripeCustomerId__c&&h.finalized_at&&R.timestamp(h.finalized_at)<=R.timestamp(model.conf.cutoff)&&!['void','draft'].includes(h.status)).map(h=>h.id));
      return model.data.stripe_invoice_lines.some(l=>headers.has(l.invoice_id)&&l.product_id===(type==='usage'?'prod_workflow_run':'prod_platform')&&l.period_start.slice(0,10)===start&&l.period_end.slice(0,10)===finish);
    };
    const next=R.addMonth(R.day(model.conf.month+'-01'),model.mode==='draft'?0:1);
    if(values.fee){
      const first=Math.max(next,effective);
      const prior=R.platformObligations(docs,baseDoc,first,end);
      const later=R.platformObligations(after,baseDoc,first,end);
      const slot=later.find(s=>s.hold||s.kind==='platform'&&R.day(s.start)>=first&&!alreadyBilled('platform',s.start,s.end));
      if(slot?.hold)throw Error(slot.hold);
      if(!slot)throw Error('There is no unissued recurring platform invoice within the amendment interval.');
      const prev=prior.find(s=>s.kind==='platform'&&s.start===slot.start);
      lines.push({type:'Platform',start:slot.start,end:slot.end,before:prev.amount,after:slot.amount,detail:baseTerms.cadence+' platform fee in advance'});
    }
    if(values.allowance||values.rate){
      const units=R.integer(values.units);
      if(units<0)throw Error('Enter a nonnegative usage assumption.');
      let start=Math.max(next,R.day(values.effective.slice(0,7)+'-01'));
      while(start<end&&alreadyBilled('usage',R.iso(start),R.iso(R.addMonth(start,1))))start=R.addMonth(start,1);
      if(start>=end)throw Error('There is no open usage service period within this order.');
      const stop=R.addMonth(start,1);
      const counts=list=>R.usageTerms(list,baseDoc,start,stop);
      const old=counts(docs),updated=counts(after);
      if(old.multiplePrices||updated.multiplePrices)throw Error('This usage period has multiple unit rates. Review the event-level allocation in the contract feed.');
      const oldRate=old.price,newRate=updated.price;
      lines.push({type:'Usage estimate',start:R.iso(start),end:R.iso(stop),before:R.overage(units,old.allowance,oldRate),after:R.overage(units,updated.allowance,newRate),detail:units.toLocaleString('en-US')+' assumed runs; allowance '+old.allowance.toLocaleString('en-US')+' → '+updated.allowance.toLocaleString('en-US')+'; excess rate $'+oldRate/1e6+' → $'+newRate/1e6+' per run'});
    }
    return {doc,lines,baseHash:baseTerms.pdf_sha256,customerName:account.AccountName,values:{...values},cutoff:model.conf.cutoff,month:model.conf.month,example:Boolean(item.extraction?.example||model.conf.example)};
  }
  function draftWithApprovals(bundle,intake){
    if(!bundle.files['draft_run.json'])return bundle;
    const cfg=JSON.parse(bundle.files['draft_run.json']);
    const changes=intake.filter(i=>i.approval&&(!i.approval.example||cfg.example===true)&&R.timestamp(i.approval.doc.signed_at)<=R.timestamp(cfg.as_of));
    if(!changes.length)return bundle;
    const hashes={...bundle.hashes},raw=new Map(bundle.raw||[]);
    for(const i of changes){const path='contracts/'+i.approval.doc.document_filename;hashes[path]=i.hash;raw.set(path,i.file);}
    return {...bundle,hashes,raw,reviewedAmendments:changes.map(i=>i.approval)};
  }
  function agreesWithApproval(approval,doc,terms){
    const expected=approval.doc;
    if(!terms||doc.document_id!==expected.document_id||doc.salesforce_account_id!==expected.salesforce_account_id||doc.contract_id!==expected.contract_id||doc.supersedes_document_id!==expected.supersedes_document_id)return false;
    if(!['pdf_sha256','effective_from','effective_to','invoice_change_from'].every(k=>(terms[k]||'')===(expected.terms[k]||'')))return false;
    return [['invoice_usd',R.cents],['allowance_runs',R.integer],['rate_usd',R.rate]].every(([k,parse])=>{
      const a=terms[k]||'',b=expected.terms[k]||'';
      return a&&b?parse(a)===parse(b):a===b;
    });
  }
  function applyDraftApprovals(bundle,contracts,terms,check){
    for(const a of bundle.reviewedAmendments||[]){
      const doc=a.doc,existing=contracts.find(d=>d.document_id===doc.document_id);
      const base=contracts.find(d=>d.document_id===doc.supersedes_document_id&&d.salesforce_account_id===doc.salesforce_account_id);
      if(!base)continue;
      check('Reviewed amendment base '+doc.document_id,a.baseHash,terms.get(base.document_id)?.pdf_sha256||'Missing','Signed base order');
      if(existing){
        const t=terms.get(existing.document_id)||{};
        const matches=agreesWithApproval(a,existing,t);
        check('Approved terms '+doc.document_id,true,matches,'Signed amendment and imported register');continue;
      }
      contracts.push(doc);terms.set(doc.document_id,doc.terms);
    }
  }
  Object.assign(R,{extractTerms,calculateChange,draftWithApprovals,agreesWithApproval,applyDraftApprovals});
})();
