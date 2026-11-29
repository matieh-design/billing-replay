'use strict';
(() => {
 const R=globalThis.Replay,$=id=>document.getElementById(id);
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const money=n=>n==null?'Pending':R.usd(n),nums=n=>n.toLocaleString('en-US');
 const state={result:null,data:null,filter:'attention',chargeType:'',q:'',sort:{},open:''};
 const accountNames={'1100':'Accounts receivable','1150':'Unbilled usage receivable','1160':'Platform contract asset','2200':'Deferred platform revenue','4000':'Platform revenue','4010':'Usage revenue'};
 function table(head,body,numeric=[]){return '<div class="sheet"><table><thead><tr>'+head.map((x,i)=>'<th scope="col"'+(numeric.includes(i)?' class="num"':'')+'>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div>';}
 const cells=(xs,numeric=[])=>'<tr>'+xs.map((x,i)=>'<td'+(numeric.includes(i)?' class="num"':'')+'>'+esc(x)+'</td>').join('')+'</tr>';
 const options=(xs,v)=>xs.map(([key,name])=>'<option value="'+esc(key)+'" '+(key===v?'selected':'')+'>'+esc(name)+'</option>').join('');
 function evidenceLink(path,page){
   return R.workspaceSource(path,page);

 }
 function error(message){$('error').hidden=!message;$('error').textContent=message||'';}
 function closeRoute(path){
   const query=location.hash.split('?')[1];
   const hash='#close'+(path?'/'+path:'')+(query?'?'+query:'');
   if(location.hash!==hash)history.replaceState(null,'',hash);
 }
 function revenueStatus(row){
   if(row.held)return 'Needs review';
   if(row.rev)return row.rev>0?'Increase revenue':'Reduce revenue';
   return state.journalRows.has(row.id)?'Reclassify balance':'Matched';
 }
 function reason(row){
   if(row.held)return row.attributionHold?'The workspace has no verified billing owner.':row.action;
   if(!row.rev){
     if(state.journalRows.has(row.id))return 'Revenue agrees. The contract balance needs reclassification.';
     if(row.usageReview)return 'In-term revenue agrees. Verify the runs outside the signed service dates.';
     return row.diff?'Earned revenue is fully posted. The remaining difference is in billing.':'Matches expected revenue.';
   }
   if(row.revenueReason)return row.revenueReason;
   if(row.type==='Usage'&&row.posted===0&&row.earned>0){
     return 'Verified usage exceeds the allowance. No net usage revenue was posted.';
   }
   const source=row.type==='Platform'?'the signed fee allocated to this month':'verified usage priced under the signed terms';
   return 'Posted revenue is '+(row.rev>0?'below ':'above ')+source+'. Check the ledger lines for the cause.';
 }
 function paint(){
   const o=state.result;
   const hold=o.globalHold?'<p class="notice">Close amounts are on hold. <a href="#actions/sources">Review source discrepancies in Actions</a>.</p>':'';
   $('report').innerHTML=hold+'<div class="ledger-page"><section id="section" aria-label="Revenue reconciliation"></section></div><section class="ledger-page" id="journalSection" aria-labelledby="journalHeading"></section>';
   customerList();
   renderJournal();
   const download=$('downloadJournalWorkbook'),data=state.data;
   download.onclick=async()=>{
     download.disabled=true;
     try{
       const bytes=await R.journalWorkbook(o,data);
       if(download.isConnected)downloadBlob(o.month+'-journal-entries.xlsx',new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
     }catch(e){if(download.isConnected)error('Could not export journal entries. '+e.message);}
     finally{download.disabled=false;}
   };
 }
 function downloadBlob(filename,blob){const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000);}
 R.downloadBlob=downloadBlob;
 function customerList(){
   const types=['','Usage','Platform'].map(type=>'<label><input type="radio" name="revenueType" value="'+type+'" aria-controls="listing"'+
     (state.chargeType===type?' checked':'')+'><span>'+(type||'All types')+'</span></label>').join('');
   $('section').innerHTML='<div class="variance-heading"><h2><span id="varianceLabel"></span> <strong id="revenueVariance"></strong></h2><p class="hint">Signed platform terms and verified usage compared with the service month’s ledger.</p></div>'+
     '<div class="revenue-controls"><div class="revenue-types" role="radiogroup" aria-label="Charge type">'+types+'</div>'+
     '<details class="revenue-filters"><summary>Filter and sort <span class="hint" id="count" role="status"></span></summary><div class="reconcile-filters"><label>Show<select id="filter">'+options([['attention','Differences and holds'],['all','All charges']],state.filter)+'</select></label>'+
     '<label>Search<input type="search" id="find" placeholder="Customer or charge" value="'+esc(state.q)+'"></label>'+
     '<label class="mobile-sort">Sort<select id="revenueSort"></select></label></div></details></div><div id="listing"></div>';
   $('section').querySelector('.revenue-types').onchange=e=>{state.chargeType=e.target.value;renderRows(true);};
   $('find').oninput=e=>{state.q=e.target.value;renderRows(true);};
   $('filter').onchange=e=>{state.filter=e.target.value;renderRows(true);};
   renderRows();
 }
 function renderRows(filtersChanged=false){
   const report=state.result;
   const scope=state.chargeType?report.rows.filter(r=>r.type===state.chargeType):report.rows;
   const type=state.chargeType.toLowerCase();
   const held=report.globalHold||(scope.length>0&&scope.every(r=>r.held));
   $('varianceLabel').textContent=type?'Net '+type+' revenue variance':'Net revenue variance';
   $('revenueVariance').textContent=held?'Pending':money(R.sum(scope.filter(r=>!r.held),r=>r.rev));
   const query=state.q.trim().toLowerCase();
   const rows=scope.filter(r=>(state.filter==='all'||revenueStatus(r)!=='Matched')&&
     (r.name+' '+r.type).toLowerCase().includes(query)).sort((a,b)=>Math.abs(b.rev||0)-Math.abs(a.rev||0)||a.name.localeCompare(b.name)||a.type.localeCompare(b.type));
   if(filtersChanged&&!rows.some(r=>r.id===state.open)){state.open='';closeRoute('');}
   $('count').textContent=(state.q?state.q+' · ':$('filter').selectedOptions[0].textContent+' · ')+rows.length+' of '+scope.length+(type?' '+type+' charges':' charge rows');
   const h=['Customer','Charge type','Expected','Posted','Variance','Why it differs'];
   const workspace=state.result.workspaceCases.find(w=>w.id===state.open);
   const cases=workspace?'<details class="workspace-review" data-workspace-detail="'+esc(workspace.id)+'" open><summary>'+esc(workspace.id)+', '+nums(workspace.units)+' unassigned runs</summary><p>'+esc(workspace.action)+'</p><a href="#usage/workspace/'+encodeURIComponent(workspace.id)+'">View '+nums(workspace.ids.length)+' meter records</a></details>':'';
   const body=rows.map(r=>{
     const active=state.open===r.id;
     const status=revenueStatus(r);
     const figures=[r.held?null:r.earned,r.posted,r.held?null:r.rev].map((v,i)=>{
       const amount=(i===2&&v>0?'+':'')+money(v);
       return '<td class="num'+(i===2?' variance':'')+'" data-label="'+h[i+2]+'" data-cents="'+(v??'')+'">'+esc(amount)+'</td>';
     }).join('');
     return '<tr class="account-row" data-result="'+status+'"><td><button class="link rowbtn" data-row="'+esc(r.id)+'" aria-label="'+esc(r.name+', '+r.type)+'" aria-expanded="'+active+'">'+esc(r.name)+'</button></td><td class="charge-kind">'+esc(r.type)+'</td>'+figures+'<td class="variance-reason">'+esc(reason(r))+'</td></tr>'+
       (active?'<tr><td class="detailCell case-detail-cell" colspan="'+h.length+'"><div class="case-paper">'+detail(r)+'</div></td></tr>':'');
   }).join('');
   const empty=query||state.chargeType?'No charges match these filters.':state.filter==='attention'&&state.result.rows.length?'All charge rows match posted revenue.':'No charge rows for this period.';
   $('listing').innerHTML=(rows.length?'<div class="table-frame"><div class="sheet customer-sheet"><table aria-label="Revenue reconciliation"><thead><tr>'+h.map((n,i)=>'<th scope="col"'+(i>=2&&i<=4?' class="num"':'')+'>'+n+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table></div></div>':'<p class="hint">'+empty+'</p>')+cases;
   const sort=$('revenueSort');
   sort.replaceChildren(new Option('Default order',''));
   sort.disabled=!rows.length;
   if(rows.length)R.bindReconciliationSort($('listing').querySelector('.customer-sheet table'),['name','type','earned','posted','rev'],state.sort,sort);
   $('report').querySelectorAll('[data-row]').forEach(b=>b.onclick=()=>{
     const id=b.dataset.row;state.open=state.open===id?'':id;
     closeRoute(state.open?'customer/'+encodeURIComponent(id):'');
     renderRows();document.querySelector('[data-row="'+CSS.escape(id)+'"]')?.focus({preventScroll:true});
   });
   
   const openRow=rows.find(row=>row.id===state.open);
   $('report').querySelectorAll('details[data-evidence]').forEach(el=>{
     el.ontoggle=()=>{
       const target=el.querySelector('.scroll');
       if(!el.open||target.hasChildNodes())return;
       const ref=openRow.refs[Number(el.dataset.evidence)],ids=new Set(ref.ids);
       const records=state.data[ref.table].filter(record=>ids.has(R.sourceRows([record],R.keys[ref.table])[0]));
       const heads=Object.keys(records[0]||{});
       target.innerHTML=records.length?table(heads,records.map(record=>cells(heads.map(h=>record[h]))).join('')):
         '<p class="hint">No matching records at the cutoff.</p>';
     };
   });
 }
 const serviceDate=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
 function schedule(caption,headings,rows,{total,note}={}){
   const line=(values,result=false)=>{
     const span=values.length===2&&headings.length>2?' colspan="'+(headings.length-1)+'"':'';
     return '<tr'+(result?' class="result"':'')+'><th scope="row"'+(result?span:'')+'>'+esc(values[0])+'</th>'+
       values.slice(1).map(v=>'<td class="num"'+(result?'':span)+'>'+esc(v)+'</td>').join('')+'</tr>';
   };
   return '<div class="revenue-sheet"><table class="revenue-lines"><caption>'+esc(caption)+'</caption><thead><tr>'+
     headings.map((h,i)=>'<th scope="col"'+(i?' class="num"':'')+'>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
     rows.map(values=>line(values)).join('')+(total?line(total,true):'')+'</tbody></table>'+(note?'<p class="hint">'+esc(note)+'</p>':'')+'</div>';
 }
 function serviceRange(from,through){
   return serviceDate.formatRange(new Date(from+'T00:00:00Z'),new Date(through+'T00:00:00Z'));
 }
 function subscriptionPricing(fees){
   const feeText=f=>money(f.amount)+(f.cadence==='annual'?' per year':' per month');
   let prices='<dd>Pending signed pricing</dd>';
   if(fees.length){
     const first=fees[0];
     prices=fees.every(f=>f.amount===first.amount&&f.cadence===first.cadence)?'<dd>'+esc(feeText(first))+'</dd>':
       fees.map(f=>'<dd>'+esc(feeText(f))+' <small>'+esc(serviceRange(f.from,f.through))+'</small></dd>').join('');
   }
   return '<section class="usage-pricing" aria-label="Contract pricing"><dl><dt>Base platform fee</dt>'+prices+'</dl>'+
     '<p>'+(fees.length?'Billed in advance. ':'')+'Included runs carry no additional usage charge.</p></section>';
 }
 function usageSupport(row,support,comparePosting=true){
   const rate=R.usdPerRun;
   const pricing=subscriptionPricing(support.platformFees||[]);
   let usage;
   if(row.attributionHold){
     const exposure=row.conditionalUsage;
     const addedExcess=Math.max(0,row.units+exposure.runs-row.allowance)-support.excessRuns;
     usage=schedule('Unverified usage',['Input','If ownership is confirmed'],[
       ['Verified customer runs',nums(row.units)],['Unassigned runs',nums(exposure.runs)],
       ['Included allowance',nums(row.allowance)],['Additional excess runs',nums(addedExcess)],['Overage per excess run',rate(row.price)]
     ],{total:['Conditional increase',money(exposure.amount)],note:'Applies only if all unassigned runs belong to this customer. Excluded from the journal.'});
   }else{
     const posted=comparePosting?support.recordedBasis:null;
     const postingHeaders={allowance:'Posted · old allowance',rate:'Posted · invoice rate',cutoff:'Posted · earlier usage',concession:'Posted · before concession'};
     const headings=posted?['Input','Expected',postingHeaders[posted.kind]||'Posted basis']:['Input','Expected'];
     const line=(label,key,value,format)=>{
       const cells=[label,format(value)];
       if(posted&&value!==posted[key])cells.push(format(posted[key]));
       return cells;
     };
     const lines=[
       line('Verified runs','units',row.units,nums),
       line('Included allowance','allowance',row.allowance,nums),
       line('Excess runs','excessRuns',support.excessRuns,nums),
       line('Overage per excess run','price',row.price,rate)
     ];
     if(support.concession||posted?.concession){
       lines.push(line('Overage before concession','grossCharge',support.grossCharge,money),
         line('Approved concession','concession',support.concession,v=>money(0-v)));
     }
     let note='';
     if(posted?.kind==='allowance'||posted?.kind==='cutoff'){
       const change=support.excessRuns-posted.excessRuns;
       note='The posting priced '+nums(Math.abs(change))+(change<0?' extra runs.':' fewer excess runs.');
     }else if(posted?.kind==='rate'){
       const change=row.price-posted.price;
       note='The signed rate is '+rate(Math.abs(change))+(change<0?' less':' more')+' per excess run than the invoice rate.';
     }
     if(note)note+=' '+(row.rev<0?'Reduce':'Increase')+' the usage accrual by '+money(Math.abs(row.rev))+'.';
     usage=schedule('Usage overage',headings,lines,
       {total:line(posted?'Usage overage charge':'Expected overage','amount',row.earned,money),note});
   }
   const windows=support.allowanceTerms;
   if(windows.length&&(windows.length>1||windows[0].days!==support.periodDays)){
     const periods=windows.map(w=>[serviceRange(w.from,w.through),nums(w.runs),nums(w.days),
       (w.runs*w.days/support.periodDays).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})]);
     usage+=schedule('Allowance proration',['Service dates','Monthly allowance','Days of '+support.periodDays,'Prorated runs'],periods,
       {total:['Included runs for the month',nums(row.allowance)],note:'Shares are shown to two decimal places. The contract allowance uses their unrounded sum, rounded once to a whole run.'});
   }
   return '<div class="usage-workpaper">'+pricing+'<div class="usage-schedules">'+usage+'</div></div>';
 }
 R.usageChargeWorkpaper=row=>row.revenueSupport&&(!row.held||row.attributionHold)?usageSupport(row,row.revenueSupport,false):'';
 function platformSupport(support,held){
   const terms=support.serviceTerms;
   if(!terms.length)return '';
   const fullDate=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
   const utc=value=>new Date(value+'T00:00:00Z');
   const headers=['Term',...terms.map(t=>terms.length>2?t.documentId:t.label)];
   const signedDate=value=>value?fullDate.format(utc(value)):'Pending';
   function dateRow(label,format){
     const dates=terms.map(format);
     if(dates.length>1&&(held||!support.rounding)&&dates[0]!=='Pending'&&dates[0]!=='—'&&dates.every(d=>d===dates[0])){
       return [label,dates[0]+(dates.length===2?' (both terms)':' (all terms)')];
     }
     return [label,...dates];
   }
   const rows=[dateRow('Service start',t=>signedDate(t.serviceStart)),dateRow('Last service day',t=>signedDate(t.lastServiceDay)),
     dateRow('Service in this close',t=>t.periodStart?serviceDate.formatRange(utc(t.periodStart),utc(t.periodThrough)):t.periodVerified?'—':'Pending')];
   if(held)return schedule('Platform service dates',headers,rows);
   const amounts=new Map(support.components.map(c=>[c.documentId,c]));
   const componentValues=(field,format)=>terms.map(t=>amounts.has(t.documentId)?format(amounts.get(t.documentId)[field]):'—');
   rows.push(['Signed amount',...componentValues('amount',money)],['Service days',...componentValues('days',nums)],
     ['Basis days',...componentValues('basisDays',nums)]);
   const total=support.components.length>1||support.rounding?['Earned in period',...componentValues('earned',money)]:null;
   if(support.rounding){
     headers.push('Final rounding');
     rows.forEach(row=>row.push('—'));
     total.push(money(support.rounding));
   }
   return schedule('Platform recognition',headers,rows,{total});
 }
 function detail(r){
   const entries=state.result.entries.filter(e=>e.finding===r.id);
   const actionLink=(route,label)=>'<a href="#'+esc(route)+'?period='+encodeURIComponent(r.period)+'">'+esc(label)+'</a>';
   const ledger=r.type==='Platform'?'platform revenue':'the usage accrual';
   let decision='No revenue entry needed',next='';
   if(r.held){
     decision=r.attributionHold?'Confirm workspace ownership':'Hold the posting';
     next=r.attributionHold?actionLink('usage/ownership','Review ownership'):actionLink(state.result.globalHold?'actions/sources':'actions','Review open actions');
   }else if(entries.length){
     decision=r.rev?(r.rev>0?'Increase ':'Reduce ')+ledger:'Reclassify the contract balance';
     next=actionLink('close/journal/'+encodeURIComponent(r.id),entries.length===1?'View proposed entry':'View proposed entries');
   }else if(r.diff||r.usageReview){
     next=r.usageReview?actionLink('usage','Review usage'):actionLink('billing','Review billing');
   }
   const support=r.revenueSupport;
   let work='';
   if(support&&r.type==='Platform')work=platformSupport(support,r.held);
   else if(support&&(!r.held||r.attributionHold))work=usageSupport(r,support);
   const documents=r.links.map(l=>{
     const label=esc(l.label.replace(/(\d)–(?=\d)/g,'$1 to ')),url=evidenceLink(l.path,l.page);
     return url?'<a target="_blank" rel="noopener" href="'+esc(url)+'">'+label+'</a>':'<span>'+label+'</span>';
   }).join('');
   const evidence=r.refs.map((ref,i)=>{
     const label=ref.label.endsWith('source records')?'Verified meter records':ref.label;
     return '<details data-evidence="'+i+'"><summary>'+esc(label)+' ('+ref.ids.length+')</summary><p class="hint">'+esc(ref.table)+'.csv</p><div class="scroll"></div></details>';
   }).join('');
   return '<header class="revenue-decision"><h3 class="decision" tabindex="-1">'+esc(decision)+'</h3>'+next+'</header>'+
     (work?'<div class="revenue-workpaper"><div class="revenue-support">'+work+'</div></div>':'')+
     '<details class="revenue-evidence"><summary>View source records</summary><div class="sources">'+documents+evidence+'</div></details>';
 }
 function journalRow(entry,report,index){
   const balances=report.rollforward.filter(b=>b.ns===entry.ns&&(b.account===entry.debit||b.account===entry.credit));
   const supportId='journal-balance-'+index;
   const toggle=balances.length?'<button type="button" class="link balance-toggle" aria-expanded="false" aria-controls="'+supportId+'" aria-label="'+esc('Balance support for '+entry.customer+', '+entry.description)+'">Balance support</button>':'';
   const row='<tr><th scope="row"><a data-journal-finding="'+esc(entry.finding)+'" href="#close/customer/'+encodeURIComponent(entry.finding)+'">'+esc(entry.customer)+'</a></th><td>'+esc(entry.description)+toggle+'</td><td>'+esc(entry.debit+' '+accountNames[entry.debit])+'</td><td>'+esc(entry.credit+' '+accountNames[entry.credit])+'</td><td class="num">'+money(entry.amount)+'</td></tr>';
   if(!balances.length)return row;
   const entryMovement=b=>b.account===entry.debit?entry.amount:-entry.amount;
   const otherEntries=b=>b.adjust-entryMovement(b);
   const steps=[['Opening balance',b=>b.open],['Posted activity',b=>b.move],['This entry',entryMovement]];
   if(balances.some(b=>otherEntries(b)!==0))steps.push(['Other proposed entries',otherEntries]);
   steps.push(['Adjusted month-end balance',b=>b.close],['Later postings through cutoff',b=>b.subsequent],['Balance at cutoff',b=>b.cutoff]);
   const columns=balances.map((_,i)=>i+1);
   const calculation=table(['Movement',...balances.map(b=>b.account+' '+accountNames[b.account])],
     steps.map(([label,value])=>cells([label,...balances.map(b=>money(value(b)))],columns)).join(''),columns);
   return row+'<tr id="'+supportId+'" hidden><td colspan="5" class="detailCell"><div class="balance-support"><h3>'+esc(entry.customer)+' · Balance support</h3>'+
     '<p class="hint">'+esc(report.month)+' close · Through '+esc(report.cutoff)+' · Debit balances are positive.</p>'+calculation+'</div></td></tr>';
 }
 function renderJournal(){
   const o=state.result,s=$('journalSection');
   const total=money(R.sum(o.entries,e=>e.amount));
   const rows=o.entries.map((entry,i)=>journalRow(entry,o,i)).join('');
   s.innerHTML='<header class="section-head"><h2 id="journalHeading" tabindex="-1">Proposed journal entries</h2><button type="button" id="downloadJournalWorkbook">Download journal entries + support (.xlsx)</button></header><div class="book-totals"><div><span>Proposed entries</span><b>'+o.entries.length+'</b></div><div><span>Debits</span> <b>'+total+'</b></div><div><span>Credits</span> <b>'+total+'</b></div></div><p class="hint">Controller approval for the '+esc(o.month)+' posting period. Amounts in USD.</p>'+'<p class="scroll-hint schedule-hint">Scroll across for journal accounts and amounts.</p>'+table(['Customer','Purpose','Debit','Credit','Amount'],rows,[4])+'<p class="hint">Debits and credits balance at '+total+'. Balance-sheet reclassifications have zero revenue effect.</p>';
   s.querySelectorAll('.balance-toggle').forEach(button=>button.onclick=()=>{
     const support=$(button.getAttribute('aria-controls'));
     support.hidden=!support.hidden;
     button.setAttribute('aria-expanded',String(!support.hidden));
   });
 }
 R.openLedger=(report,data,detail='',id='')=>{
   const workspace=detail==='workspace'&&report.workspaceCases.some(w=>w.id===id);
   const row=detail==='customer'&&report.rows.find(r=>r.id===id);
   Object.assign(state,{result:report,data,journalRows:new Set(report.entries.map(e=>e.finding)),filter:row?'all':'attention',chargeType:'',sort:{},q:row?row.name:'',open:workspace||row?id:''});
   paint();
 };
})();
