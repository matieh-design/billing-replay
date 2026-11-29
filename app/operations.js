import { publishedAsset } from './published';
import { readWorkspaceRoute } from './workspace-route';

export function mountWorkspace() {
  const R=globalThis.Replay, $=id=>document.getElementById(id);
  const safe=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const number=v=>Number(v).toLocaleString('en-US');
  const monthName=m=>new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(R.day(m+'-01')*86400000);
  const routePath=()=>location.hash.split('?')[0];
  const linkedPeriod=()=>new URLSearchParams(location.hash.split('?')[1]).get('period');
  const plural=(n,word)=>number(n)+' '+word+(n===1?'':'s');
  const short=d=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(R.day(d)*86400000);
  const cell=v=>'<td>'+safe(v)+'</td>';
  const money=v=>v==null?'Held':R.usd(v);
  const dt=(name,val)=>'<div><dt>'+safe(name)+'</dt><dd>'+safe(val)+'</dd></div>';
  const button=(route,label,primary=false)=>'<a class="op-button'+(primary?' op-primary':'')+'" href="#'+route+'">'+safe(label)+'</a>';
  const badge=(label,held=false)=>'<span class="op-badge'+(held?' needs':'')+'">'+safe(label)+'</span>';
  const table=(heads,rows,label)=>'<div class="op-table" data-schedule="'+safe(label)+'" role="region" tabindex="0" aria-label="'+safe(label)+'"><table><thead><tr>'+heads.map(s=>'<th scope="col">'+safe(s)+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
  const title=(name,description,action='')=>'<div class="op-heading"><div><h1 tabindex="-1">'+name+'</h1><p>'+safe(description)+'</p></div>'+action+'</div>';
  const block=(name,content,action='')=>'<section class="op-block"><div class="op-subhead"><h2>'+name+'</h2>'+action+'</div>'+content+'</section>';
  const links=new Map();
  const billingViews=new Map();
  const hosted=R.hostedStore, published=new URLSearchParams(location.search).get('snapshot')==='published';
  let rememberBilling;
  let db, model, record, page, staged, busy=false, readOnly=published, importVersion=0;
  const registerDate=new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});
  function note(msg='',bad=false){
    const el=$(bad?'error':'opsStatus'),other=$(bad?'opsStatus':'error');
    const sources=$('dataSources');
    if(msg&&sources){
      const target=sources.querySelector('.import-preview')||sources.querySelector('.feed-detail[open] form')||sources.querySelector('.import-banner');
      target.after(el);
    }
    other.hidden=true;el.textContent=msg;el.hidden=!msg;
  }
  function fileLink(path,pageNumber=1,bundle=record?.bundle){
    const key=(bundle===record?.bundle?'active/':'preview/')+path;
    const f=bundle.raw?.get(path),shared=f&&hosted?.evidenceURL(f,pageNumber);
    if(shared)return shared;
    let url=links.get(key);
    if(!url){
      if(f)url=URL.createObjectURL(f);
      else if(bundle.hashes[path]&&bundle.hashes[path]===R.seed?.bundle.hashes[path])url=publishedAsset('October/'+path);
      if(!url)return '';
      links.set(key,url);
    }
    return url+'#page='+Number(pageNumber||1);
  }
  R.workspaceSource=fileLink;
  function eligibleIntake(item){return model.conf.example===true||!(item.testSource||item.approval?.example||item.extraction?.example);}
  function openIntake(){
    return db.intake.filter(i=>eligibleIntake(i)&&(!i.month||i.month<=record.month)&&!i.resolvedAt&&!R.resolvedIntake(i,model)&&
      (model.accounts.has(i.customer)||(!i.customer&&i.month===record.month)));
  }
  function activeIntake(){return openIntake().filter(i=>!i.approval);}
  const reviewFor=d=>db.reviews.find(r=>r.doc===d.document_id&&r.basis===R.docBasis(d,model));
  const needsLoad=d=>!d.billing_loaded_at||R.timestamp(d.billing_loaded_at)>R.timestamp(model.conf.cutoff);
  const importedChange=d=>db.imports.some(i=>(i.month===record.month||(i.month<record.month&&i.example===Boolean(model.conf.example)))&&i.changedDocs?.includes(d.document_id))&&!reviewFor(d);
  const changes=()=>model.docs.filter(d=>needsLoad(d)||importedChange(d)).sort((a,b)=>b.signed_at.localeCompare(a.signed_at));
  const nameOf=id=>model.accounts.get(id)?.AccountName||id;
  const snapshotDate=()=>R.cutoffLabel(model.conf.cutoff);
  function feedVolume(f){
    const d=model.data;
    return ({contracts:number(model.docs.length)+' documents',usage:model.draft?.scope==='platform'?'Awaiting meter':number(model.report.usageStats.month)+' runs',customers:number(model.accounts.size)+' customers',invoices:d.stripe_invoices?number(d.stripe_invoices.length)+' invoice headers':model.mode==='draft'?'Draft lines only':'Awaiting source',ledger:d.netsuite_gl_detail?number(d.netsuite_gl_detail.length)+' GL lines':'Awaiting close'})[f.id];
  }
  function intakeURL(item){
    const shared=hosted?.evidenceURL(item.file);
    if(shared)return shared;
    const key='intake/'+item.hash;
    if(!links.has(key))links.set(key,URL.createObjectURL(item.file));
    return links.get(key);
  }
  function contractSources(doc,byId){
    let current=doc,cadence='';
    const seen=new Set();
    while(current&&current.contract_id===doc.contract_id&&current.salesforce_account_id===doc.salesforce_account_id&&!seen.has(current.document_id)){
      seen.add(current.document_id);
      cadence=cadence||model.terms.get(current.document_id)?.cadence;
      if(current.document_type==='order_form')return {order:current,cadence};
      current=byId.get(current.supersedes_document_id);
    }
    return {order:null,cadence};
  }
  function contractDate(value,missing){
    if(!value)return '<span aria-label="'+safe(missing)+'">—</span>';
    const iso=value.slice(0,10);
    return '<time datetime="'+safe(iso)+'">'+registerDate.format(R.day(iso)*86400000)+'</time>';
  }
  const dateCell=(value,missing)=>'<td class="register-date">'+contractDate(value,missing)+'</td>';
  function contractDetails(d,order,review,schedule){
    const terms=model.terms.get(d.document_id)||{},amendment=d.document_type==='amendment';
    const pdf=fileLink('contracts/'+d.document_filename,terms.page);
    const termRows=R.amendmentChanges(d,model).map(([name,prior,value])=>'<tr>'+cell(name)+(amendment?cell(prior):'')+cell(value)+'</tr>');
    const evidence='<dl class="register-evidence"><div><dt>Signed PDF</dt><dd>'+(pdf?'<a target="_blank" rel="noopener" href="'+safe(pdf)+'">'+safe(d.document_filename)+'</a>':'Source unavailable')+'</dd></div>'+
      dt('Citation',[terms.page?'Page '+terms.page:'',terms.clause].filter(Boolean).join(' / ')||'Unavailable')+
      (amendment&&order?'<div><dt>Order form</dt><dd><a href="#contracts/'+safe(encodeURIComponent(order.document_id))+'">'+safe(order.document_id)+'</a></dd></div>':'')+
      (review?dt('Reviewed by',review.reviewer+' / '+review.at.slice(0,10)):'')+'</dl>';
    const acknowledge=(needsLoad(d)||importedChange(d))&&!review?'<form data-review="'+safe(d.document_id)+'"><label>Reviewer<input name="reviewer" required maxlength="100"></label><button>Acknowledge change</button></form>':'';
    return '<div class="doc-body"><dl class="register-mobile-dates">'+schedule+'</dl><div class="terms-comparison"><h3>Signed terms</h3>'+table(['Term',...(amendment?['Previous']:[]),'Signed value'],termRows,'Contract terms')+'</div><div class="source-slip"><h3>Review record</h3>'+evidence+acknowledge+'</div></div>';
  }
  function contractCount(count){
    return count===model.docs.length?plural(count,'document'):number(count)+' of '+plural(model.docs.length,'document');
  }
  function contractRegister(filter,id,byId){
    const docs=model.docs.filter(d=>{
      if(filter==='orders')return d.document_type==='order_form';
      if(filter==='changes')return d.document_type==='amendment'||needsLoad(d)||importedChange(d);
      return true;
    }).sort((a,b)=>
      Number(b.document_type==='amendment')-Number(a.document_type==='amendment')||
      R.timestamp(b.signed_at)-R.timestamp(a.signed_at)||
      nameOf(a.salesforce_account_id).localeCompare(nameOf(b.salesforce_account_id))||
      a.document_id.localeCompare(b.document_id));
    const headings=['Customer / document','Order form signed','Amendment signed','Effective from','Last service day','Cadence','Billing status'];
    const rows=docs.map(d=>{
      const amendment=d.document_type==='amendment',open=d.document_id===id;
      const {order,cadence}=contractSources(d,byId);
      const identifier=safe(d.document_id),review=reviewFor(d);
      const loaded=d.billing_loaded_at&&R.timestamp(d.billing_loaded_at)<=R.timestamp(model.conf.cutoff);
      const status=loaded?(importedChange(d)?'Review change':'Loaded'):review?'Reviewed / load pending':'Load pending';
      const lastDay=d.effective_to?R.iso(R.day(d.effective_to)-1):'';
      const schedule=[contractDate(order?.signed_at,'Order form unavailable'),contractDate(amendment?d.signed_at:'','No amendment on this row'),
        contractDate(d.effective_from,'Effective date unavailable'),contractDate(lastDay,'End date unavailable'),safe(cadence||'Review')];
      const mobileDates=open?schedule.map((value,i)=>'<div><dt>'+headings[i+1]+'</dt><dd>'+value+'</dd></div>').join(''):'';
      return '<tr class="register-row'+(amendment?' amendment-row':'')+(open?' is-open':'')+'"><th scope="row"><button type="button" id="open-'+identifier+'" data-contract="'+identifier+'" aria-expanded="'+open+'" aria-controls="detail-'+identifier+'"><span><strong>'+safe(nameOf(d.salesforce_account_id))+'</strong><small>'+(amendment?'Amendment':'Order form')+' / '+identifier+'</small></span></button></th>'+
        schedule.map(value=>'<td class="register-date">'+value+'</td>').join('')+'<td>'+badge(status,!loaded||status==='Review change')+'</td></tr>'+
        '<tr class="register-detail" id="detail-'+identifier+'"'+(open?'':' hidden')+'><td colspan="'+headings.length+'">'+(open?contractDetails(d,order,review,mobileDates):'')+'</td></tr>';
    });
    const options=[['all','All agreements'],['orders','Order forms'],['changes','Changes and amendments']];
    const controls='<div class="reconcile-filters register-filters"><label>Customer or document ID<input id="contractSearch" type="search" placeholder="Search documents"></label>'+
      '<label>Show<select id="contractFilter">'+options.map(([value,label])=>'<option value="'+value+'"'+(value===filter?' selected':'')+'>'+label+'</option>').join('')+'</select></label></div>';
    const empty='<p class="op-empty" id="contractEmpty"'+(docs.length?' hidden':'')+'>'+
      (model.docs.length?'No documents match these filters. <button type="button" id="allContracts">Show all documents</button>':'No documents in this period.')+'</p>';
    return '<section class="op-block register-book"><div class="register-toolbar"><div class="register-title"><h2>Contract register <span class="register-count" id="contractCount" role="status">'+contractCount(docs.length)+'</span></h2></div>'+controls+'</div>'+
      empty+table(headings,rows,'Contract register')+'</section>';
  }
  function searchRegister(){
    const query=$('contractSearch').value.trim().toLowerCase();
    let count=0;
    for(const row of $('contractRegister').querySelectorAll('.register-row')){
      const button=row.querySelector('[data-contract]'),customer=button.querySelector('strong').textContent;
      row.hidden=!customer.toLowerCase().includes(query)&&!button.dataset.contract.toLowerCase().includes(query);
      row.nextElementSibling.hidden=row.hidden||button.getAttribute('aria-expanded')!=='true';
      if(!row.hidden)count++;
    }
    $('contractCount').textContent=contractCount(count);
    $('contractEmpty').hidden=count>0;
  }
  function updateRegister(filter,id){
    const query=$('contractSearch').value;
    const route=['contracts',...(filter==='all'?[]:[filter]),...(id?[encodeURIComponent(id)]:[])];
    history.replaceState(null,'','#'+route.join('/'));
    $('contractRegister').innerHTML=contractRegister(filter,id,new Map(model.docs.map(d=>[d.document_id,d])));
    $('contractSearch').value=query;
    if(query)searchRegister();
    if(readOnly)$('contractRegister').querySelectorAll('form input,form button').forEach(el=>el.disabled=true);
  }
  function contracts(detail,sub){
    const filter=['orders','changes'].includes(detail)?detail:'all';
    const id=filter==='all'?detail:sub;
    const pending=activeIntake();
    const byId=new Map(model.docs.map(d=>[d.document_id,d]));
    const approved=db.intake.filter(i=>eligibleIntake(i)&&i.approval&&model.accounts.has(i.customer));
    const approvedRows=approved.map(item=>{
      const {doc,customerName}=item.approval;
      return '<tr><td><a href="#contracts/review/'+safe(item.hash)+'">'+safe(doc.document_id)+'</a></td>'+cell(customerName)+
        dateCell(contractSources(doc,byId).order?.signed_at,'Order form unavailable')+dateCell(doc.signed_at,'Signing date unavailable')+dateCell(doc.effective_from,'Effective date unavailable')+'</tr>';
    });
    const intakeRows=pending.map(i=>'<tr data-intake="'+safe(i.hash)+'"><td>'+(i.kind==='amendment'?'<a href="#contracts/review/'+safe(i.hash)+'">'+safe(i.name)+'</a>':'<a href="'+safe(intakeURL(i))+'" target="_blank" rel="noopener">'+safe(i.name)+'</a>')+'</td>'+cell(nameOf(i.customer)||'Select in review')+cell(i.effective||'Review date')+cell('Awaiting review')+'</tr>');
    return title('Contracts','Review incoming agreements, amendment notices and the signed terms that drive billing.')+
      '<div class="intake-toolbar"><details class="op-disclosure" id="uploadSigned"><summary>Upload a signed PDF</summary><form id="pdfForm">'+
      '<label>Signed PDF<input type="file" name="pdf" accept=".pdf,application/pdf" required></label><label>Document type<select name="kind"><option value="amendment">Amendment</option><option value="order_form">Order form</option></select></label>'+
      '<details class="intake-hints"><summary>Customer and effective date (optional)</summary><label><span>Customer<small hidden> (required)</small></span><select name="customer"><option value="">Identify from PDF</option>'+[...model.accounts.values()].map(a=>'<option value="'+safe(a.AccountId)+'">'+safe(a.AccountName)+'</option>').join('')+'</select></label>'+
      '<label><span>Effective from<small hidden> (required)</small></span><input type="date" name="effective"></label></details><button class="primary" type="submit">Review amendment</button></form>'+
      '<p id="orderUploadHelp" hidden>The PDF goes into Incoming documents. Import the reviewed contract terms to complete intake.</p>'+
      '</details>'+button('settings/contracts','Import contract terms')+'</div>'+
      (pending.length?block('Incoming documents',table(['Document','Customer','Effective','Status'],intakeRows,'Incoming documents')):'')+
      (approved.length?block('Approved amendments',table(['Amendment','Customer','Order form signed','Amendment signed','Effective from'],approvedRows,'Approved amendments')):'')+
      '<div id="contractRegister">'+contractRegister(filter,id,byId)+'</div>';
  }
  function usage(){
    if(model.draft?.scope==='platform')return title('Account usage','This advance billing snapshot contains platform charges only.',button('settings','Import a full period'));
    return '<div class="usage-sheet">'+title('Account usage','Metered runs for '+monthName(record.month)+'.',button('settings/usage','Import usage'))+
      '<div class="reconcile-filters meter-search"><label>Account owner, customer or workspace<input type="search" id="usageSearch" list="usageOwners" data-month="'+safe(record.month)+'" aria-controls="usageResults" placeholder="Name or workspace ID"></label><datalist id="usageOwners"></datalist><button type="button" id="clearUsageSearch" hidden>Clear search</button><span id="usageMatchCount" role="status"></span></div><div id="usageResults"></div></div>';
  }
  function workspaceUsage(events){
    const grouped=new Map();
    for(const event of events){
      let workspace=grouped.get(event.product_account_id);
      if(!workspace){
        workspace={id:event.product_account_id,records:[],runs:0};
        grouped.set(workspace.id,workspace);
      }
      workspace.records.push(event);
      workspace.runs+=R.integer(event.units);
    }
    return [...grouped.values()].sort((a,b)=>a.id.localeCompare(b.id));
  }
  function bindUsage(id,query,showOwnership){
    const input=$('usageSearch'),clear=$('clearUsageSearch'),results=$('usageResults');
    const prepared=R.prepare(model.data,record.bundle,record.month,model.conf.cutoff,true);
    const dates=Array.from({length:prepared.end-prepared.start},(_,i)=>R.iso(prepared.start+i));
    const hasMeter=prepared.monthUsage.length>0||dates.some(date=>prepared.meterDays.get(date));
    const coverage=new Map((model.draft?.rows||model.report.rows).filter(r=>r.outsideUsage?.length).map(r=>[r.accountId||r.sf,r]));
    const owners=new Set(), accounts=[];
    for(const [key,source] of model.accounts){
      const name=source.AccountName||key,owner=(source.AccountOwner||'').trim();
      if(owner)owners.add(owner);
      const workspaces=workspaceUsage(prepared.grouped.get(key)||[]);
      const ownerLabel=owner||'No account owner';
      accounts.push({key,name,ownerLabel,workspaces,runs:R.sum(workspaces,w=>w.runs),coverage:coverage.get(key),
        search:[name,ownerLabel,key,...workspaces.map(w=>w.id)].join(' ').toLowerCase()});
    }
    accounts.sort((a,b)=>b.runs-a.runs||Number(!a.workspaces.length)-Number(!b.workspaces.length)||a.name.localeCompare(b.name)||a.key.localeCompare(b.key));
    const byKey=new Map(accounts.map(a=>[a.key,a]));
    const unassigned=workspaceUsage(prepared.unassigned);
    $('usageOwners').innerHTML=[...owners].sort((a,b)=>a.localeCompare(b)).map(owner=>'<option value="'+safe(owner)+'"></option>').join('');
    function search(){
      const words=input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches=text=>words.every(word=>text.includes(word));
      const found=accounts.filter(a=>matches(a.search));
      const held=unassigned.filter(w=>matches('unassigned unmapped workspace '+w.id.toLowerCase()));
      clear.hidden=!words.length;
      $('usageMatchCount').textContent=plural(found.length,'account')+(held.length?' · '+plural(held.length,'unassigned workspace'):'');
      results.innerHTML=words.length&&!found.length&&!held.length?'<p class="op-empty">No usage matches this search.</p>':accountUsageResults(found,held,hasMeter,id,words.length>0,showOwnership);
    }
    results.onclick=event=>{
      const button=event.target.closest('button[data-usage-account]');
      if(!button)return;
      const detail=$(button.getAttribute('aria-controls'));
      const opening=detail.hidden;
      button.setAttribute('aria-expanded',String(opening));
      if(opening&&!detail.cells[0].hasChildNodes()){
        detail.cells[0].innerHTML=accountUsageDetail(byKey.get(button.dataset.usageAccount),dates,prepared.meterDays);
        bindDailyTrend(detail.querySelector('.usage-trend'));
      }
      detail.hidden=!opening;
    };
    input.value=query;input.oninput=search;
    clear.onclick=()=>{input.value='';search();input.focus();};
    search();
  }
  function dailyTrend(account,dates,meterDays){
    const totals=new Map();
    for(const workspace of account.workspaces){
      for(const event of workspace.records){
        const date=event.service_date.slice(0,10);
        totals.set(date,(totals.get(date)||0)+R.integer(event.units));
      }
    }
    const peak=Math.max(1,...totals.values()),unit=10**Math.floor(Math.log10(peak));
    const ceiling=Math.ceil(peak/unit)*unit;
    let path='',connect=false;
    const points=dates.map((date,i)=>{
      const complete=meterDays.get(date)===true;
      const runs=totals.get(date)??(complete?0:null);
      const x=Number((480*i/(dates.length-1)).toFixed(2));
      const y=runs===null?null:Number((80*(1-runs/ceiling)).toFixed(2));
      if(complete)path+=(connect?' L':' M')+x+' '+y;
      connect=complete;
      const value=runs===null?'Meter data unavailable':complete?plural(runs,'run'):plural(runs,'observed run')+' · incomplete data';
      return '<g data-date="'+date+'" data-runs="'+(runs??'')+'" data-x="'+x+'" data-label="'+safe(short(date)+' · '+value)+'">'+
        (y===null?'':'<circle class="'+(complete?'':'partial')+'" cx="'+x+'" cy="'+y+'" r="2"/>')+'</g>';
    }).join('');
    const label='Daily usage for '+account.name+' · '+monthName(record.month);
    return '<figure class="usage-trend"><figcaption><strong>Daily usage</strong><span class="usage-reading"></span></figcaption>'+
      '<div class="usage-trend-chart"><div class="usage-scale" aria-hidden="true"><span>'+number(ceiling)+'</span><span>0</span></div>'+
      '<div class="usage-trend-plot"><svg role="img" aria-label="'+safe(label)+'" viewBox="0 -4 480 88" preserveAspectRatio="none">'+
      '<path class="usage-guides" d="M0 0 H480 M0 80 H480"/><line class="usage-cursor" y1="0" y2="80"/>'+
      '<path class="usage-line" d="'+path+'"/>'+points+'</svg>'+
      '<input type="range" aria-label="'+safe('Inspect daily usage for '+account.name)+'" min="1" max="'+dates.length+'" value="'+dates.length+'"></div>'+
      '<div class="usage-dates" aria-hidden="true"><span>'+short(dates[0])+'</span><span>'+short(dates[Math.floor(dates.length/2)])+'</span><span>'+short(dates[dates.length-1])+'</span></div></div>'+
      (dates.some(date=>!meterDays.get(date))?'<p class="usage-gap-note">Gaps and hollow points indicate incomplete meter data.</p>':'')+'</figure>';
  }
  function bindDailyTrend(figure){
    const picker=figure.querySelector('input'),reading=figure.querySelector('.usage-reading');
    const points=figure.querySelectorAll('[data-date]'),cursor=figure.querySelector('.usage-cursor');
    let previous;
    function update(){
      const point=points[picker.valueAsNumber-1];
      if(previous===point)return;
      previous?.classList.remove('selected');
      point.classList.add('selected');
      cursor.setAttribute('x1',point.dataset.x);cursor.setAttribute('x2',point.dataset.x);
      reading.textContent=point.dataset.label;
      picker.setAttribute('aria-valuetext',point.dataset.label);
      previous=point;
    }
    picker.oninput=update;
    picker.onpointermove=event=>{
      if(event.pointerType!=='mouse'||event.buttons)return;
      const box=picker.getBoundingClientRect();
      picker.value=1+Math.round((points.length-1)*(event.clientX-box.left)/box.width);
      update();
    };
    update();
  }
  function accountUsageDetail(account,dates,meterDays){
    const outside=account.coverage;
    const coverage=outside?'<h3>Usage outside contract dates</h3><p>'+safe(outside.usageReview)+'</p>'+
      table(['Service date','Workspace','Source event','Runs'],outside.outsideUsage.map(x=>'<tr>'+[x.service_date,x.product_account_id,x.record_id,number(x.units)].map(cell).join('')+'</tr>'),'Usage outside contract dates'):'';
    return '<div class="usage-support">'+dailyTrend(account,dates,meterDays)+coverage+'</div>';
  }
  function accountUsageResults(accounts,unassigned,hasMeter,id,filtered,showOwnership){
    const runs=R.sum(accounts,a=>a.runs),held=R.sum(unassigned,w=>w.runs);
    const count=value=>hasMeter?number(value):'—';
    const scope=filtered?' in results':'',heldLabel='Unassigned runs'+scope;
    const totals='<dl class="usage-totals">'+dt('Attributed runs'+scope,count(runs))+'<div><dt>'+
      (unassigned.length?'<a href="#usage/ownership">'+heldLabel+'</a>':heldLabel)+'</dt><dd>'+count(held)+'</dd></div></dl>';
    const rows=accounts.map((a,i)=>{
      const active=a.workspaces.length>0,detail='usage-account-detail-'+i;
      const label=active?'<button type="button" data-usage-account="'+safe(a.key)+'" aria-expanded="false" aria-controls="'+detail+'">'+safe(a.name)+'</button>':safe(a.name);
      const message=a.coverage?'Outside contract dates':active?'':'No verified usage';
      return '<tr class="usage-account"><th scope="row">'+label+'<span class="usage-owner">'+safe(a.ownerLabel)+'</span>'+(message?'<small>'+message+'</small>':'')+'</th>'+cell(a.ownerLabel)+cell(number(a.workspaces.length))+cell(active?number(a.runs):'—')+'</tr>'+
        (active?'<tr class="usage-account-detail" id="'+detail+'" hidden><td colspan="4"></td></tr>':'');
    });
    const notice=!hasMeter?'No meter data is available for this service month.':model.report.globalHold?'Source checks are on hold. Totals reflect available meter records.':'';
    const exceptions=unassigned.map(w=>'<details class="op-disclosure"'+(id===w.id?' open':'')+'><summary>'+safe(w.id)+' / '+plural(w.runs,'unassigned run')+'</summary><p>Product Operations must verify the billing customer and effective dates before these runs can be billed.</p>'+
      table(['Service date','Source event','Runs','Ingested'],w.records.map(x=>'<tr>'+[x.service_date,x.record_id,number(x.units),x.ingested_at].map(cell).join('')+'</tr>'),'Unassigned meter records')+
      (!model.mode?button('close/workspace/'+encodeURIComponent(w.id),'Open close evidence'):'')+'</details>');
    return totals+(notice?'<p class="usage-note">'+notice+'</p>':'')+
      '<div id="usageAccounts">'+block('Accounts',rows.length?table(['Customer account','Account owner','Metered workspaces','Runs'],rows,'Account usage'):'<p class="op-empty">No customer accounts in these results.</p>')+'</div>'+
      (exceptions.length||showOwnership?'<div id="usageOwnership">'+block('Unassigned workspaces',exceptions.join('')||'<p class="op-empty">No unassigned workspaces in these results.</p>')+'</div>':'');
  }
  function billingRows(){
    if(!model.draft)return model.report.rows;
    const labels={platform:'Platform',upgrade:'Platform upgrade',usage:'Usage',concession:'Concession',contract:'Contract'};
    return model.draft.rows.map(r=>{
      const actual=R.sum(r.lines.filter(line=>line.state==='issued'),line=>R.cents(line.amount_usd));
      const openDraft=r.actual-actual,held=r.expected==null,diff=held?null:r.expected-actual;
      const billingResult=held?'Needs review':r.review?'Check draft':openDraft?'In draft':diff?'Unissued':'Matched';
      return {...r,type:labels[r.kind],actual,openDraft,held,diff,billingResult};
    });
  }
  const billingDifference=value=>value==null?'Pending':(value>0?'+':'')+money(value);
  function billingComparison(issuanceNote){
    const nextStep='<span class="billing-issuance">'+safe(issuanceNote)+'</span>';
    if(model.report.globalHold){
      const issues=model.report.controls.filter(check=>check.status==='Hold');
      return '<div id="billingComparison">'+block('Comparison on hold','<p>Resolve these source discrepancies and refresh the period.</p><ul>'+issues.map(c=>'<li>'+safe(c.name)+', expected '+safe(c.expected)+', observed '+safe(c.observed)+'</li>').join('')+'</ul><a href="#settings">Open source imports</a><p class="billing-basis">'+nextStep+'</p>')+'</div>';
    }
    const rows=billingRows(),draft=Boolean(model.draft);
    const confirmed=rows.filter(r=>!r.held);
    const held=rows.length-confirmed.length;
    const total=getValue=>held&&!confirmed.length?null:R.sum(confirmed,getValue);
    const amount=v=>v==null?'Pending':money(v);
    const heads=['Customer','Charge','Expected',draft?'Issued to date':'Issued, net of credits',...(draft?['Open draft']:[]),'Difference','Result'];
    const needsReview=r=>Boolean(r.held||r.usageReview||r.diff!==0||draft&&r.review);
    const concerns=rows.filter(needsReview).length;
    const statuses=rows.map(r=>{
      if(draft)return r.billingResult;
      if(r.attributionHold)return 'Verify ownership';
      if(r.held)return r.status==='Review coverage'?r.status:'Needs review';
      if(r.diff>0)return 'Underbilled';
      if(r.diff<0)return 'Overbilled';
      return r.usageReview?'Review usage':'Matched';
    });
    const lines=rows.map((r,index)=>{
      const status=statuses[index];
      const tone=r.held?'held':status==='Overbilled'?'credit':status==='Matched'?'matched':'review';
      return '<tr class="billing-line'+(draft?' has-draft':'')+'" data-concern="'+needsReview(r)+'"'+(needsReview(r)?'':' hidden')+'>'+
        '<th scope="row"><button type="button" data-billing-row="'+index+'" aria-expanded="false" aria-controls="billing-detail-'+index+'">'+safe(r.name)+'</button></th>'+
        cell(r.type)+'<td class="num" data-cents="'+(r.expected??'')+'" data-label="Expected">'+amount(r.expected)+'</td><td class="num" data-cents="'+r.actual+'" data-label="'+(draft?'Issued to date':'Issued, net')+'">'+money(r.actual)+'</td>'+
        (draft?'<td class="num" data-cents="'+r.openDraft+'" data-label="Open draft">'+money(r.openDraft)+'</td>':'')+'<td class="num billing-difference" data-cents="'+(r.held?'':r.diff)+'" data-label="Difference">'+billingDifference(r.held?null:r.diff)+'</td><td><span class="billing-result '+tone+'">'+safe(status)+'</span></td></tr>'+
        '<tr class="billing-detail" id="billing-detail-'+index+'" hidden><td colspan="'+heads.length+'"></td></tr>';
    });
    const under=total(r=>Math.max(0,r.diff)),over=total(r=>Math.max(0,-r.diff));
    const gross=under+over;
    const bar=gross>0?'<span style="flex-grow:'+under+'"></span><span style="flex-grow:'+over+'"></span>':'';
    const summary='<div class="billing-statement"><dl class="billing-totals">'+dt('Expected billing',amount(total(r=>r.expected)))+dt(draft?'Issued to date':'Issued, net of credits',amount(total(r=>r.actual)))+dt('Net difference',billingDifference(total(r=>r.diff)))+'</dl>'+
      '<dl class="billing-breakdown" aria-label="Confirmed differences and held charges">'+dt(draft?'Expected above issued':'Underbilled',amount(under))+
      dt(draft?'Issued above expected':'Overbilled',amount(over))+dt('Charges held',number(held))+'</dl>'+
      '<div class="billing-variance-bar" aria-hidden="true">'+bar+'</div>';
    const scope=held?' Totals exclude held charges.':'';
    const basis=draft?'Differences compare expected charges with issued lines. Open drafts appear separately.':'Issued amounts include advance invoices covering this month, less issued credits.';
    const totalsNote='<p class="billing-basis">'+safe(basis+scope)+nextStep+'</p></div>';
    const choices=values=>[...new Set(values)].sort().map(value=>'<option>'+safe(value)+'</option>').join('');
    const count='<span class="hint" id="billingCount" role="status">'+number(concerns)+' of '+plural(rows.length,'charge')+'</span>';
    const filters='<div class="billing-controls"><button type="button" id="billingFilterToggle" aria-expanded="false" aria-controls="billingFilterFields">Filter and sort</button>'+
      '<span id="billingFilterContext">Differences and holds</span><div class="reconcile-filters" id="billingFilterFields"><label>Customer<input id="billingSearch" type="search" placeholder="Find a customer"></label>'+
      '<label>Charge<select id="billingCharge"><option value="">All charge types</option>'+choices(rows.map(r=>r.type))+'</select></label>'+
      '<label>Result<select id="billingFilter"><option value="review">Differences and holds</option><option value="all">All results</option>'+choices(statuses)+'</select></label>'+
      '<label class="mobile-sort">Sort by<select id="billingSort"><option value="">Default order</option></select></label></div></div>';
    const empty='<p class="op-empty" id="billingEmpty" hidden><span></span>'+(rows.length?' <button type="button" id="showAllCharges">Show all charges</button>':'')+'</p>';
    return '<div id="billingComparison">'+summary+totalsNote+block('Charge comparison',filters+empty+table(heads,lines,'Billing comparison'),count)+'</div>';
  }
  function updateBillingFilterContext(){
    const customer=$('billingSearch').value.trim(),sort=$('billingSort');
    $('billingFilterContext').textContent=[$('billingFilter').selectedOptions[0].textContent,$('billingCharge').value,customer&&'Customer “'+customer+'”',sort.value&&sort.selectedOptions[0].textContent].filter(Boolean).join(', ');
  }
  function bindBillingTable(focus,customerId){
    const scope=$('billingComparison'),grid=scope.querySelector('table');
    if(!grid)return;
    const rows=Array.from(grid.querySelectorAll('.billing-line'));
    const charges=billingRows(),{month,revision}=record;
    const rowKeys=charges.map(r=>r.id||JSON.stringify([r.sf,r.kind,r.start,r.end]));
    const evidence=history.state?.billingEvidence;
    const returning=evidence?.view.month===month&&evidence.view.revision===revision?evidence:null;
    const previous=billingViews.get(month);
    const saved=(focus&&returning?.view)||(previous?.revision===revision?previous:returning?.view);
    const search=$('billingSearch'),charge=$('billingCharge'),result=$('billingFilter'),toggle=$('billingFilterToggle');
    if(saved){
      search.value=saved.search;
      charge.value=saved.charge;
      result.value=saved.result;
      if(charge.selectedIndex<0)charge.selectedIndex=0;
      if(result.selectedIndex<0)result.selectedIndex=0;
      toggle?.setAttribute('aria-expanded',String(saved.filtersOpen));
    }
    const keys=['name','type','expected','actual',...(model.draft?['openDraft']:[]),'diff','status'];
    const sort={...saved?.sort};
    R.bindReconciliationSort(grid,keys,sort,$('billingSort'));
    function showDetail(row,open){
      const button=row.querySelector('[data-billing-row]'),detail=row.nextElementSibling;
      if(open&&!detail.firstElementChild.hasChildNodes())detail.firstElementChild.innerHTML=billingEvidence(charges[button.dataset.billingRow]);
      button.setAttribute('aria-expanded',String(open));detail.hidden=!open;
    }
    function filter(){
      const query=search.value.trim().toLowerCase();
      let count=0;
      for(const row of rows){
        const matches=result.value==='all'||(result.value==='review'?row.dataset.concern==='true':row.lastElementChild.textContent===result.value);
        row.hidden=!matches||(charge.value&&row.cells[1].textContent!==charge.value)||!row.cells[0].textContent.toLowerCase().includes(query);
        if(row.hidden)showDetail(row,false);else count++;
      }
      $('billingCount').textContent=number(count)+' of '+plural(rows.length,'charge');
      $('billingEmpty').hidden=count>0;
      if(!count)$('billingEmpty').firstElementChild.textContent=!rows.length?'No charges cover this service period.':
        result.value==='review'&&!query&&!charge.value?'All charges match.':'No charges match these filters.';
      updateBillingFilterContext();
    }
    search.oninput=charge.onchange=result.onchange=filter;
    filter();
    rows.forEach((row,i)=>{if(!row.hidden&&saved?.open.includes(rowKeys[i]))showDetail(row,true);});
    if($('showAllCharges'))$('showAllCharges').onclick=()=>{
      search.value='';charge.value='';result.value='all';filter();
      grid.querySelector('.billing-line:not([hidden]) button')?.focus();
    };
    rememberBilling=(leaving=false,link=null)=>{
      const open=rowKeys.filter((key,i)=>!rows[i].nextElementSibling.hidden);
      const view={month,revision,search:search.value,charge:charge.value,result:result.value,sort,open,filtersOpen:toggle?.getAttribute('aria-expanded')==='true'};
      billingViews.set(month,view);
      if(leaving){
        const origin=link?.closest('.billing-detail')?.previousElementSibling.querySelector('[data-billing-row]');
        history.replaceState({...history.state,billingEvidence:{view,row:origin&&rowKeys[origin.dataset.billingRow],href:link?.hash}},'');
      }
    };
    grid.addEventListener('click',e=>{
      const button=e.target.closest('[data-billing-row]');
      if(button)showDetail(button.closest('tr'),button.getAttribute('aria-expanded')==='false');
    });
    if(customerId){
      const row=rows[rowKeys.indexOf(customerId)];
      if(row.hidden){search.value='';charge.value='';result.value='all';filter();}
      showDetail(row,true);
      return row.querySelector('[data-billing-row]');
    }
    if(returning?.row){
      const row=rows[rowKeys.indexOf(returning.row)];
      if(row&&!row.hidden&&!row.nextElementSibling.hidden)
        return Array.from(row.nextElementSibling.querySelectorAll('a')).find(a=>a.hash===returning.href);
    }
  }
  function billingEvidence(r){
    const draft=Boolean(model.draft);
    const docs=draft?r.contracts:r.refs.find(ref=>ref.table==='contract_register').ids;
    const agreements=docs.map(id=>'<a href="#contracts/'+safe(encodeURIComponent(id))+'">'+safe(id)+'</a>').join(', ');
    const included=['Advance billing periods','Signed catch-up charge','Included workflow runs','Service-month usage','Expected usage charge','Approved concession'];
    let expected,issued,usageWorkpaper='';
    if(draft){
      expected=dt('Service period',r.start+' through '+R.iso(R.day(r.end)-1));
      if(r.held)expected+=dt('Pending',r.reasons.join(' '));
      else if(r.kind==='usage'&&r.quantity!=null&&r.price!=null){
        expected+=dt('Excess runs',number(r.quantity))+dt('Overage per excess run',R.usdPerRun(r.price))+dt('Expected usage overage',money(r.expected));
      }else expected+=dt('Signed charge',money(r.expected));
      issued=r.lines.map(l=>dt(l.document_id+' / '+l.state,l.line_id+', '+l.amount_usd+' USD')).join('');
      if(r.review&&!r.held)expected+=dt('Review',r.reasons.join(' / '));
    }else{
      expected=r.held?dt('Pending',r.action):'';
      if(r.type==='Usage')usageWorkpaper=R.usageChargeWorkpaper(r);
      if(!usageWorkpaper&&(!r.held||r.status==='Review coverage'))expected+=r.math.filter(([key])=>included.includes(key)).map(([k,v])=>dt(k,v)).join('');
      const sourceIds=new Set(r.refs.find(ref=>ref.table==='stripe_invoice_lines').ids);
      issued=model.data.stripe_invoice_lines.filter(l=>sourceIds.has(l.id)).map(l=>{
        const invoice=model.data.stripe_invoices.find(inv=>inv.id===l.invoice_id);
        const value=money(R.integer(l.amount)-R.integer(l.discount_amount));
        return dt(invoice?.number||l.invoice_id,value+', '+l.period_start.slice(0,10)+' through '+R.iso(R.day(l.period_end)-1)+', '+l.id);
      }).join('');
      issued+=r.math.filter(([k])=>k==='Credits on record').map(([k,v])=>dt(k,v)).join('');
      if(r.applied)issued+=dt('Credits applied',money(r.applied));
    }
    if(!draft&&r.usageReview)expected+=dt('Usage outside contract dates',r.usageReview);
    const other=draft?'':r.links.filter(l=>l.path==='billing_followups.pdf').map(l=>{
      const url=fileLink(l.path,l.page);
      return url?'<a href="'+safe(url)+'" target="_blank" rel="noopener">'+safe(l.label)+'</a>':safe(l.label);
    }).join(', ');
    const begin=r.start||record.month+'-01',end=r.end||R.iso(R.addMonth(R.day(begin),1));
    const pending=activeIntake().filter(item=>item.customer===(r.sf||r.accountId)&&(!item.effective||item.effective<end)&&(!item.effectiveTo||item.effectiveTo>begin));
    const reviewLinks=pending.map(item=>'<a href="'+(item.kind==='amendment'?'#contracts/review/'+safe(item.hash):'#contracts')+'">'+safe(item.name)+'</a>').join(', ');
    return '<div class="billing-evidence"><div><h3>Expected billing</h3>'+(expected?'<dl>'+expected+'</dl>':'')+usageWorkpaper+
      (agreements?'<p>Signed terms: '+agreements+'</p>':'')+(other?'<p>Approval evidence: '+other+'</p>':'')+
      (reviewLinks?'<p>Contract review pending: '+reviewLinks+'</p>':'')+(r.attributionHold?'<a href="#usage/ownership">Open usage ownership</a>':'')+'</div>'+
      '<div><h3>'+(draft?'Billing lines':'Issued billing')+'</h3>'+(issued?'<dl>'+issued+'</dl>':'<p>No '+(draft?'billing':'finalized invoice')+' lines cover this charge.</p>')+(!draft?'<p><a href="#close/customer/'+safe(encodeURIComponent(r.id))+'">View revenue and accounting evidence</a></p>':'')+'</div></div>';
  }
  function billing(){
    const approved=db.intake.filter(i=>eligibleIntake(i)&&i.approval&&model.accounts.has(i.customer)&&i.approval.month===record.month).sort((a,b)=>b.approval.at.localeCompare(a.approval.at));
    const schedule=approved.length?block('Approved next-bill changes',approved.map(i=>'<details class="scheduled-change" '+(routePath()==='#billing/amendments'?'open':'')+'><summary>'+safe(i.approval.customerName)+' / '+safe(i.approval.values.document)+'</summary>'+R.billImpact(i.approval,true,model)+'<a href="#contracts/review/'+i.hash+'">Signed amendment and approval</a></details>').join('')):'';

    const service=monthName(record.month)+' service',cutoff=registerDate.format(R.day(model.conf.cutoff)*86400000);
    const description=model.draft?'The '+(model.draft.scope==='platform'?'platform-only ':'')+'pre-issue snapshot for '+service+' includes records through '+cutoff+'.':
      'Billing for '+service+' is finalized through '+cutoff+'.';
    const nextStep=model.draft?'Review open drafts before issuing in NetSuite.':'Issue invoices and credits in NetSuite.';
    return title('Billing reconciliation',description)+billingComparison(nextStep)+schedule;
  }
  function periodClose(){
    const month=monthName(record.month);
    if(model.draft)return title('Period close',month+' has a pre-issue snapshot. Import finalized billing and ERP files to reconcile revenue and prepare journal entries.',button('settings','Import finalized period'));
    return title('Period close',month+' service · Cutoff '+snapshotDate())+'<div id="report"></div>';
  }
  function actions(){
    const intake=openIntake();
    return R.actionDashboard(model,{intake:intake.filter(i=>!i.approval),approved:intake.filter(i=>i.approval),changes:changes(),reviewFor,rejectedImports:db.rejectedImports||[]});
  }
  function termPreview(d){
    const doc=d.doc,m=staged.model,t=m.terms.get(doc.document_id),pdf=fileLink('contracts/'+doc.document_filename,t.page,staged.bundle);
    return '<details class="term-preview"><summary>'+safe(d.label)+'</summary><a target="_blank" rel="noopener" href="'+safe(pdf)+'">Signed PDF, page '+safe(t.page)+'</a> / '+safe(t.clause)+'<p>Effective '+safe(doc.effective_from)+' through '+safe(R.iso(R.day(doc.effective_to)-1))+'.</p>'+
      table(['Term','Previous','Incoming'],d.values.map(row=>'<tr>'+row.map(cell).join('')+'</tr>'),'Incoming signed terms')+'</details>';
  }
  function importPanel(){
    const stagedPanel=staged?'<section class="import-preview"><h2 tabindex="-1">Import review</h2><p>'+safe(staged.label)+' / '+safe(monthName(staged.model.conf.month))+' / '+safe(staged.model.conf.cutoff)+'</p><p>'+number(staged.model.docs.length)+' signed documents. '+(staged.revision?'Applying replaces this month’s current snapshot.':'Applying adds this service month to the period selector.')+(staged.model.conf.example?' This snapshot is marked as test data.':'')+'</p>'+staged.delta.map(termPreview).join('')+(staged.requiresReview?'<label class="sign-import">Terms reviewed by<input id="termReviewer" maxlength="100"></label>':'')+'<button class="primary" id="acceptImport">Apply snapshot</button> <button id="cancelImport">Discard preview</button></section>':'';
    return '<div class="import-banner"><div><h2>Import a period</h2><p>Select a complete close or pre-issue draft folder. Each month opens its latest accepted snapshot. Import history lists earlier cutoffs.</p></div><form id="snapshotForm"><label>Snapshot folder<input type="file" name="folder" webkitdirectory multiple required></label><button>Validate folder</button></form></div>'+stagedPanel;
  }
  function settings(id){
    const f=R.feeds.find(x=>x.id===id);
    const sources=R.feeds.map(feed=>'<details class="feed-detail" name="source-feed" data-source="'+feed.id+'" '+(f===feed?'open':'')+'><summary><span><strong>'+safe(feed.title)+'</strong><small>'+safe(feed.source)+'</small></span><span>'+safe(feedVolume(feed))+'</span></summary><div><dl class="feed-fields">'+dt('Current input','CSV snapshot')+dt('Planned integration',feed.future)+'</dl><p>'+safe(feed.detail)+'</p>'+
      (model.mode==='draft'?'<p class="hint">Refresh this draft with a complete pre-issue folder.</p>':'<form data-feed="'+feed.id+'"><label>Replace this feed at the active cutoff<input type="file" name="files" multiple required accept=".csv,.json,.pdf"></label><button>Validate feed</button></form><p class="hint">Select '+safe(feed.tables.map(t=>t.split('/').pop()+'.csv').join(', '))+', source_counts.csv and run.json.'+(feed.id==='contracts'?' Include each new or revised signed PDF.':'')+'</p>')+'</div></details>');
    const history=db.imports.filter(i=>i.month===record.month).sort((a,b)=>b.at.localeCompare(a.at));
    return title('Settings','Manage source files, integrations and import history for the selected period.')+'<div id="dataSources" class="settings-spread"><div class="settings-intake">'+
      importPanel()+'</div><div class="settings-sources">'+
      block('Source pipelines',sources.join(''))+
      '<section class="op-block" aria-labelledby="notificationSettings"><div class="op-subhead"><h2 id="notificationSettings" tabindex="-1">Slack notifications</h2><span class="hint">Planned integration</span></div>'+
      '<p>A hosted integration would notify Contract Operations when a signed order or amendment needs review, and Product Operations when usage first appears without a billing owner.</p>'+
      '<p>Each alert would link to the relevant work item. Reimporting the same document version or the same open workspace exception would keep a single alert. The workspace tracks the items in <a href="#actions">Actions</a>.</p></section>'+
      block('Import history',history.length?table(['Accepted (UTC)','Pipeline','Evidence cutoff'],history.map(i=>'<tr>'+cell(i.at)+cell(i.label+(i.reviewer?' / '+i.reviewer:''))+cell(i.cutoff)+'</tr>'),'Accepted imports'):'<p class="op-empty">'+safe(record.label)+' / '+safe(snapshotDate())+'</p>')+'</div></div>';
  }
  function clearSourceLinks(){
    for(const url of links.values())if(url.startsWith('blob:'))URL.revokeObjectURL(url);
    links.clear();
  }
  function loadView(snapshot){
    clearSourceLinks();db=snapshot;record=db.record;
    if(!record){
      model=null;staged=null;importVersion++;
      $('period').replaceChildren(new Option('No period'));$('period').disabled=true;
      $('testSnapshot').hidden=true;
      return;
    }
    const source=record.bundle;
    if(!source.files['verified/run.json']&&source.files['draft_run.json'])record={...record,bundle:R.draftWithApprovals(source,db.intake)};
    model=R.snapshot(record.bundle);staged=null;importVersion++;
    $('period').innerHTML=db.periods.map(p=>'<option '+(record.month===p?'selected':'')+' value="'+safe(p)+'">'+safe(monthName(p))+'</option>').join('');
    $('period').disabled=readOnly;
    $('testSnapshot').hidden=model.conf.example!==true;
  }
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('billing-replay-operations-v1'):null;
  function notifyTabs(){channel?.postMessage({month:record.month});}
  if(channel)channel.onmessage=async e=>{
    if(!record||readOnly||busy||record.month!==e.data?.month)return;
    try{await refresh();note('Workspace updated in another window. Review the latest source and queue status.');}
    catch(err){note(err.message,true);}
  };
  function preserveNotices(){
    // Keep shared notices alive when replacing an inline source form.
    for(const el of [$('error'),$('opsStatus')])if($('workspace').contains(el))$('workspace').before(el);
  }
  function render(focus=false){
    rememberBilling?.();rememberBilling=null;
    preserveNotices();
    if(!record){
      page='settings';
      if(location.hash!=='#settings')history.replaceState(null,'','#settings');
      document.body.dataset.section=page;document.title='Settings | Billing Replay';
      $('settingsLink').setAttribute('aria-current','page');
      $('workspace').innerHTML=title('Settings','Import the first service period to open this workspace.')+
        '<section id="dataSources" class="settings-spread"><div class="settings-intake">'+importPanel()+'</div></section>';
      return;
    }
    if(hosted&&published)$('workspaceEntry').href=location.pathname+(location.hash||'#summary');
    const route=readWorkspaceRoute(location.hash);
    if(route.hash!==location.hash)history.replaceState(null,'',route.hash);
    const {detail,sub,panel}=route;
    page=route.section;
    document.body.dataset.section=page;
    document.querySelectorAll('.ops-nav a,#settingsLink').forEach(a=>{if(a.hash==='#'+page)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
    const month=linkedPeriod();
    function unavailable(heading,message,route,label){
      $('workspace').innerHTML=title(heading,message,button(route,label));
      document.title=heading+' | Billing Replay';
      if(focus)$('workspace').querySelector('h1').focus();
    }
    if(month!==null&&month!==record.month){
      const help=published?'These workpapers cover '+monthName(R.seed.month)+'. Open the monthly workspace to select another period.':readOnly?'Allow local storage to open additional service periods, then reopen this link.':
        'Import the snapshot for '+(month||'the missing service period')+' in Settings, then reopen this link.';
      unavailable('Service period unavailable',help,readOnly?'summary':'settings',readOnly?'Open available period':'Open Settings');return;
    }
    const customerLink=(page==='close'||page==='billing')&&detail==='customer';
    const workspaceLink=['usage','close'].includes(page)&&detail==='workspace';
    const findings=customerLink?model.report.rows:model.report.workspaceCases;
    if((customerLink||workspaceLink)&&((page!=='usage'&&model.draft)||!findings?.some(item=>item.id===sub))){
      const label={usage:'Open Usage',billing:'Open Billing',close:'Open period close'};
      unavailable('Finding unavailable','This snapshot has no '+detail+' finding for '+(sub||'the missing ID')+' in '+monthName(record.month)+'. Choose a record from this period.',page,label[page]);return;
    }
    if(page==='contracts'&&detail==='review'){
      const item=db.intake.find(i=>i.hash===sub);
      if(item&&!eligibleIntake(item)){unavailable('Document unavailable','This document is marked as test data. Open a signed document from the contract register.','contracts','Contract register');return;}
      if(item?.extraction){
        const draftKey='billing-replay.amendment.'+JSON.stringify([item.hash,record.month,record.revision]);
        $('workspace').innerHTML=R.reviewScreen(item,model,intakeURL(item),draftKey);
        document.title='Amendment review | '+item.name+' | Billing Replay';
        R.bindReview(item,model,db.intake,draftKey);
        if(readOnly)$('workspace').querySelectorAll('form input,form select,form button').forEach(el=>el.disabled=true);
        if(focus)$('workspace').querySelector('h1').focus({preventScroll:true});return;
      }
      if(item?.file&&item.kind==='amendment'&&!readOnly){
        $('workspace').innerHTML='<p>Reading the signed PDF…</p>';
        (async()=>{const info=await R.readAmendment(item.file,item.hash,model);await R.updateExtraction(item.hash,info);await refresh();})().catch(e=>note(e.message,true));return;
      }
    }
    const usageCase=detail==='workspace'?sub:detail==='ownership'&&model.report.workspaceCases.length===1?model.report.workspaceCases[0].id:'';
    const usageInput=$('usageSearch');
    const usageQuery=usageInput?.dataset.month===record.month&&detail!=='workspace'?usageInput.value:'';
    const views={summary:()=>R.summaryPage(model),actions,settings:()=>settings(detail),contracts:()=>contracts(detail,sub),usage,billing,close:periodClose};
    $('workspace').innerHTML=views[page]();
    if(page==='usage'&&$('usageSearch'))bindUsage(usageCase,usageQuery,detail==='ownership');
    document.title=$('workspace').querySelector('h1').textContent+' | '+monthName(record.month)+' | Billing Replay';
    const billingTarget=page==='billing'&&bindBillingTable(focus,customerLink?sub:null);
    let evidenceSummary;
    if(page==='close'&&!model.draft){
      R.openLedger(model.report,model.data,detail,sub);
      if(detail==='customer'&&panel==='evidence'){
        const evidence=$('report').querySelector('.revenue-evidence');
        if(evidence){evidence.open=true;evidenceSummary=evidence.querySelector('summary');}
      }
    }
    if(page==='close'&&!model.draft&&detail&&focus){
      const report=$('report');
      const entry=detail==='journal'&&sub?report.querySelector('a[data-journal-finding="'+CSS.escape(sub)+'"]'):null;
      const target=evidenceSummary||entry||(detail==='journal'?$('journalHeading'):report.querySelector('.case-paper .decision,[data-workspace-detail][open] summary'))||report.querySelector('#section h2')||$('workspace').querySelector('h1');
      if(!target.matches('summary,a'))target.tabIndex=-1;
      target.focus();
    }else if(page==='actions'&&detail==='sources'){
      ($('workspace').querySelector('[data-source-exception]')||$('workspace').querySelector('h1')).focus();
    }else if(page==='actions'&&detail==='followups'){
      const selector=sub?'[data-followup-document="'+CSS.escape(sub)+'"][data-followup-period="'+CSS.escape(panel)+'"]':'[data-followup-document]';
      const target=$('workspace').querySelector(selector);
      if(target)target.focus();
      else if(sub)unavailable('Follow-up unavailable','This snapshot has no supported later-service finding for this document and service month.','actions','Open actions');
      else {note('There are no supported later-service follow-ups in this period.');$('workspace').querySelector('h1').focus();}
    }else if(page==='summary'&&detail==='process'){
      const heading=$('processTitle');
      heading.tabIndex=-1;
      heading.focus({preventScroll:true});
      heading.scrollIntoView({block:'start'});
    }else if(page==='settings'&&detail==='notifications'){
      $('notificationSettings').focus();
    }else if(page==='settings'&&detail){
      ($('dataSources').querySelector('.feed-detail[open]>summary')||$('workspace').querySelector('h1')).focus();
    }else if(billingTarget&&focus){
      billingTarget.focus();
    }else if(page==='billing'&&detail==='amendments'){
      const target=$('workspace').querySelector('.scheduled-change');
      target?.querySelector('summary')?.focus();
    }else if(page==='usage'&&['ownership','accounts','workspace'].includes(detail)){
      const target=detail==='accounts'?$('usageAccounts')?.querySelector('h2'):
        (detail==='workspace'?$('usageOwnership')?.querySelector('details[open]>summary'):null)||$('usageOwnership')?.querySelector('h2')||$('usageAccounts')?.querySelector('h2');
      if(target){if(!target.matches('summary'))target.tabIndex=-1;target.focus();}
    }else if(page==='contracts'&&detail==='intake'){
      const pdf=$('workspace').querySelector('[data-intake="'+CSS.escape(sub)+'"] a');
      if(pdf)pdf.focus();
      else unavailable('Intake item unavailable','This document is outside the pending intake for this period. Open Actions for the current work list.','actions','Open actions');
    }else if(focus){
      const selected=page==='contracts'&&$('workspace').querySelector('.register-row button[aria-expanded="true"]');
      if(selected)selected.focus();
      else $('workspace').querySelector('h1')?.focus({preventScroll:true});
    }
    if(readOnly)$('workspace').querySelectorAll('form input, form select, form button').forEach(el=>el.disabled=true);

  }
  function currentSnapshot(){return record?.revision??null;}
  async function stage(input,feed){
    const ticket=++importVersion,origin=currentSnapshot();staged=null;document.querySelector('.import-preview')?.remove();
    const selected=[...input.files];if(!selected.length)throw Error('Choose source files first.');
    note('Validating '+plural(selected.length,'source file')+'…');
    for(const [key,url] of links){if(key.startsWith('preview/')){if(url.startsWith('blob:'))URL.revokeObjectURL(url);links.delete(key);}}
    const patch=await R.readFiles(selected,!feed);
    const bundle=feed?R.replaceFeed(record.bundle,patch,feed):patch;
    const preview=R.snapshot(bundle.files['verified/run.json']?bundle:R.draftWithApprovals(bundle,db.intake));
    const target=preview.conf.month;
    try{R.assertGood(preview);}catch(error){
      const controls=preview.report.controls.filter(c=>c.status==='Hold');
      if(!controls.length||!record)throw error;
      if(ticket!==importVersion||currentSnapshot()!==origin||!input.isConnected||page!=='settings')return;
      await R.saveImportHold({month:target,fromMonth:record.month,label:feed?.title||'Period import',feedId:feed?.id||'',controls},origin);
      db.rejectedImports=(await R.workspace(record.month)).rejectedImports;
      notifyTabs();
      note(error.message,true);
      const link=document.createElement('a');
      link.href='#actions/sources?period='+(db.periods.includes(target)?target:record.month);
      link.textContent='Review in Actions';
      $('error').append(' ',link);
      return;
    }
    const existing=db.periods.includes(target)?await R.workspace(target):null;
    if(feed&&existing?.record.revision!==origin)throw Error('This feed changed in another window. Reload before staging.');
    const prior=existing&&R.snapshot(existing.record.bundle);
    R.assertHistory(prior,preview);
    if(prior&&R.timestamp(preview.conf.cutoff)<R.timestamp(prior.conf.cutoff))throw Error('A later source cutoff is already active for this period.');
    if(prior&&!prior.mode&&preview.mode==='draft')throw Error('This period already has finalized sources. Use a later service period for a pre-issue import.');
    const baseline=prior||await R.previousContracts(target,preview.conf.example);
    const delta=[];
    for(const d of preview.docs){
      const old=baseline?.docs.find(p=>p.document_id===d.document_id);
      if(!old||R.docBasis(old,baseline)!==R.docBasis(d,preview)){
        const values=R.amendmentChanges(d,preview);
        if(old){
          const before=baseline.terms.get(d.document_id)||{},after=preview.terms.get(d.document_id)||{};
          for(const key of Object.keys(after).filter(k=>after[k]!==before[k]))values.push([key,before[key]||'—',after[key]||'—']);
        }
        delta.push({doc:d,label:(old?'Revised ':'New ')+d.document_id+' / '+nameIn(preview,d.salesforce_account_id),values});
      }
    }
    if(ticket!==importVersion||currentSnapshot()!==origin||!input.isConnected||page!=='settings')return;
    staged={bundle,model:preview,feedId:feed?.id,requiresReview:(feed?.id==='contracts'&&delta.length>0)||delta.some(d=>d.label.startsWith('Revised '))||db.intake.some(item=>!item.resolvedAt&&R.resolvedIntake(item,preview)),revision:existing?.record.revision||null,label:feed?feed.title+' CSV refresh':preview.mode==='draft'?'Pre-issue folder import':'Monthly folder import',delta};
    render();$('dataSources').querySelector('.import-preview h2').focus();note('Validation passed. Review the snapshot before applying it.');
  }
  function nameIn(m,id){return m.accounts.get(id)?.AccountName||id;}
  function updateUploadKind(form){
    const order=form.elements.kind.value==='order_form',hints=form.querySelector('.intake-hints'),submit=form.querySelector('[type="submit"]');
    for(const field of [form.elements.customer,form.elements.effective]){
      const label=field.closest('label');
      field.required=order;label.querySelector('small').hidden=!order;
      if(order)submit.before(label);else hints.append(label);
    }
    hints.hidden=order;
    if(!order&&(form.elements.customer.value||form.elements.effective.value))hints.open=true;
    form.elements.customer.options[0].textContent=order?'Select a customer':'Identify from PDF';
    submit.textContent=order?'Add order form':'Review amendment';
    $('orderUploadHelp').hidden=!order;
    if(order)submit.setAttribute('aria-describedby','orderUploadHelp');else submit.removeAttribute('aria-describedby');
  }
  async function addPdf(form){
    const file=form.elements.pdf.files[0],hash=await R.toHash(await file.arrayBuffer());
    if(!file.name.toLowerCase().endsWith('.pdf')||!(await file.slice(0,1024).text()).includes('%PDF-'))throw Error('Choose a PDF document.');
    const selected=record,sourceModel=model,kind=form.elements.kind.value;
    const prior=db.intake.find(i=>i.hash===hash);
    if(prior?.kind==='amendment'){location.hash='contracts/review/'+hash;return;}
    const registered=model.docs.find(d=>model.terms.get(d.document_id)?.pdf_sha256===hash);
    if(registered){location.hash='contracts/'+encodeURIComponent(registered.document_id);return;}
    note('Reading the signed PDF on this device…');
    const info=kind==='amendment'?await R.readAmendment(file,hash,sourceModel):{};
    if(info.extraction?.example&&!sourceModel.conf.example)throw Error('This document is marked as test data. Upload a signed operational amendment.');
    const customer=form.elements.customer.value||info.extraction?.found.customer||'',effective=form.elements.effective.value||info.extraction?.found.effective||'';
    if(kind==='order_form'&&(!customer||!effective))throw Error('Enter the known customer and effective date for an order form.');
    if(effective)R.day(effective);
    if(customer&&!sourceModel.accounts.has(customer))throw Error('Select a customer in the active snapshot.');
    await R.intakeFile({hash,name:file.name,file,customer,kind,effective,at:new Date().toISOString(),month:selected.month,testSource:sourceModel.conf.example===true,...info},selected.month,selected.revision);
    await refresh(selected.month);notifyTabs();
    if(kind==='amendment')location.hash='contracts/review/'+hash;
    else note('Order form received. Import the reviewed contract feed to complete its intake.');
  }
  async function refresh(month=record.month){
    const snapshot=await R.workspace(month);
    if(!record)history.replaceState(null,'','#summary');
    else if(month!==record.month&&linkedPeriod()!==null)history.pushState(null,'','#'+page+'?period='+month);
    loadView(snapshot);render();
  }
  async function run(work){
    if(busy)return;busy=true;
    try{note();await work();}catch(e){note(e.message||'The operation could not be completed.',true);}
    finally{busy=false;}
  }
  $('skipWorkspace').onclick=e=>{
    e.preventDefault();
    const heading=$('workspace').querySelector('h1[tabindex]')||$('workspace');
    heading.focus();
  };
  $('workspace').addEventListener('toggle',e=>{
    if(!e.target.matches('.feed-detail'))return;
    const panel=$('dataSources');
    if(!panel?.contains(e.target))return;
    const feed=panel.querySelector('.feed-detail[open]')?.dataset.source;
    const route='#settings'+(feed?'/'+feed:'');
    if(location.hash!==route)history.replaceState(null,'',route);
  },true);
  $('workspace').addEventListener('submit',e=>{
    if(e.target.closest('#report'))return;
    e.preventDefault();const f=e.target;
    if(readOnly)return;
    run(async()=>{
      if(f.id==='snapshotForm'||f.dataset.feed){await stage(f.elements.folder||f.elements.files,R.feeds.find(x=>x.id===f.dataset.feed));return;}
      if(f.id==='amendmentReview'){
        const item=db.intake.find(i=>eligibleIntake(i)&&i.hash===routePath().split('/')[2]);
        if(!item||!f.elements.confirm.checked)throw Error('Confirm that you reviewed the signed PDF.');
        const values=R.readAmendmentForm(f),preview=R.calculateChange(model,item,values,db.intake);
        await R.approveAmendment(item.hash,values,f.elements.reviewer.value,preview,record,model);
        await refresh();notifyTabs();note('Amendment approved. Its next-bill comparison is saved in Billing.');return;
      }
      if(f.id==='pdfForm'){await addPdf(f);return;}
      if(f.dataset.review){
        const doc=model.docs.find(d=>d.document_id===f.dataset.review),reviewer=f.elements.reviewer.value.trim();if(!reviewer)throw Error('Enter the reviewer name.');
        await R.saveReview(doc.document_id,R.docBasis(doc,model),reviewer,record.month,record.revision);await refresh();notifyTabs();note('Review acknowledged. Billing load status follows the source register.');return;
      }
    });
  });
  $('workspace').addEventListener('input',e=>{
    if(e.target.id==='contractSearch')searchRegister();
  });
  $('workspace').addEventListener('change',e=>{
    if(e.target.matches('#pdfForm [name="kind"]'))updateUploadKind(e.target.form);
    if(e.target.id==='contractFilter'){updateRegister(e.target.value,'');$('contractFilter').focus();}
    if(e.target.id==='billingSort')updateBillingFilterContext();
  });
  $('workspace').addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.hasAttribute('data-action-filter')){R.filterActionDashboard(b);return;}
    if(b.id==='allContracts'){
      $('contractSearch').value='';updateRegister('all','');$('contractSearch').focus();return;
    }
    if(b.id==='billingFilterToggle'){
      b.setAttribute('aria-expanded',String(b.getAttribute('aria-expanded')==='false'));
      return;
    }
    if(b.matches('#billingComparison [data-sort]'))updateBillingFilterContext();
    if(b.dataset.contract){
      const id=b.dataset.contract;
      updateRegister($('contractFilter').value,b.getAttribute('aria-expanded')==='true'?'':id);
      $('open-'+id).focus({preventScroll:true});
      return;
    }
    if(b.id==='cancelImport'){
      const feed=staged?.feedId;
      staged=null;render();note('Preview discarded.');
      const source=feed&&$('dataSources').querySelector('[data-source="'+CSS.escape(feed)+'"]');
      if(source)source.open=true;
      (source?.querySelector('input')||$('snapshotForm').elements.folder).focus();
    }
    if(b.id==='acceptImport')run(async()=>{
      const s=staged;if(!s)return;
      const reviewer=$('termReviewer')?.value.trim()||'';
      if(s.requiresReview&&!reviewer){$('termReviewer').focus();throw Error('Enter the name of the reviewer who checked the incoming signed terms.');}
      await R.commitImport(s.bundle,s.model,s.label,s.revision,reviewer,s.feedId);await refresh(s.model.conf.month);notifyTabs();
      note(s.label+' applied. Billing and contract changes reflect the new snapshot.');
    });
  });
  $('period').onchange=e=>run(async()=>{const month=e.target.value;await R.choosePeriod(month);await refresh(month);note(monthName(month)+' loaded.');});
  document.addEventListener('click',e=>{
    const link=e.target.closest('a[href^="#"]');
    if(!link||e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    if(link.hash!==location.hash)rememberBilling?.(true,link);
    else if(routePath()==='#actions/sources'){e.preventDefault();render(true);}
    else if(routePath()==='#summary/process'){$('processTitle').focus();$('processTitle').scrollIntoView({block:'start'});}
  });
  window.addEventListener('pagehide',()=>rememberBilling?.(true,document.activeElement));
  async function followRoute(focus,snapshot=db){
    const hash=location.hash,month=linkedPeriod();
    if(!readOnly&&month!==null&&snapshot?.record){
      if(snapshot===db&&!snapshot.periods.includes(month))snapshot=await R.workspace(record.month);
      if(snapshot.periods.includes(month)){
        if(snapshot.record.month!==month)snapshot=await R.workspace(month);
        if(location.hash===hash)await R.choosePeriod(month);
      }
    }
    if(snapshot!==db)loadView(snapshot);
    if(hash!==location.hash)return followRoute(focus);
    render(focus);
  }
  window.addEventListener('hashchange',()=>{if(!record){if(db)render();return;}note();followRoute(true).catch(err=>note(err.message,true));});
  window.addEventListener('pageshow',e=>{
    if(e.persisted&&record&&!readOnly&&linkedPeriod()!==null){
      R.workspace().then(snapshot=>followRoute(true,snapshot)).catch(err=>note(err.message,true));
    }else if(e.persisted&&record&&!readOnly&&location.hash.startsWith('#contracts/review/')){
      const confirm=$('amendmentReview')?.elements.confirm;
      if(confirm){confirm.checked=false;$('approveAmendment').disabled=true;}
      refresh().catch(err=>note(err.message,true));
    }
  });
  function showUnavailable(error){
    readOnly=true;record=null;db=null;staged=null;model=null;
    clearSourceLinks();preserveNotices();
    $('period').replaceChildren();$('period').disabled=true;$('testSnapshot').hidden=true;
    $('workspace').innerHTML=title('Shared workspace unavailable','Try the connection again or open the published October close.')+
      '<button type="button" id="retryWorkspace">Retry connection</button> <a href="?snapshot=published#summary">Open published workpapers</a>';
    $('retryWorkspace').onclick=()=>location.reload();
    note(error.message||'Could not connect to the shared workspace.',true);
  }
  (async()=>{
    let snapshot;
    if(hosted)document.querySelector('.ops-footer span').textContent='Hosted workspace';
    $('publishedSnapshot').hidden=!published;
    if(published){
      document.querySelector('.environment').textContent='Published close';
    }else{
      if(hosted)document.querySelector('.environment').textContent='Shared workspace';
      try{snapshot=await R.workspace();}
      catch(error){
        if(hosted){showUnavailable(error);return;}
        readOnly=true;note('Local storage is unavailable. The current snapshot is read-only.',true);
      }
      $('sharedWorkspace').hidden=!hosted;
    }
    if(!snapshot&&!R.seed){showUnavailable(Error('The workspace could not be opened.'));return;}
    snapshot??={record:R.seed,periods:[R.seed.month],reviews:[],intake:[],imports:[]};
    try{await followRoute(linkedPeriod()!==null||/^#(?:contracts\/|close(?:\/|$)|billing\/(?:customer|close)(?:\/|$))/.test(location.hash),snapshot);}catch(e){note(e.message,true);}
  })();
}
