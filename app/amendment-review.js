'use strict';
(() => {
  const R=globalThis.Replay;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={document:'Amendment ID',signed:'Signed date',effective:'Effective date',until:'Last day of change (optional)',fee:'Platform fee per invoice (USD)',allowance:'Included runs per month',rate:'Overage per run (USD)'};
  const drafts=new Map();
  function readDraft(key){
    if(drafts.has(key))return drafts.get(key);
    try{return JSON.parse(sessionStorage.getItem(key));}catch{return null;}
  }
  function storeDraft(key,values){
    if(values)drafts.set(key,values);else drafts.delete(key);
    // File URLs can restrict session storage. Keep ordinary in-tab navigation working there.
    try{
      if(values)sessionStorage.setItem(key,JSON.stringify(values));else sessionStorage.removeItem(key);
    }catch{}
  }
  let library,active;
  const textByPage=new WeakMap();
  async function readPageText(page){
    if(!textByPage.has(page)){
      const content=await page.getTextContent();
      const text=content.items.filter(t=>typeof t.str==='string').map(t=>t.str+(t.hasEOL?'\n':' ')).join('').trim();
      textByPage.set(page,text);
    }
    return textByPage.get(page);
  }
  function pdfLibrary(){
    if(!library)library=new Promise((resolve,reject)=>{
      const tag=document.createElement('script');
      tag.src='app/vendor/pdf-reader.js';
      tag.onload=()=>globalThis.billingPDF.then(resolve,reject);
      tag.onerror=()=>reject(Error('The PDF reader could not load. Reopen the workspace with its app files available.'));
      document.head.append(tag);
    });
    return library;
  }
  async function openPDF(file,hash){
    if(active?.hash===hash)return active.promise;
    active?.promise.then(d=>d.destroy()).catch(()=>{});
    const promise=(async()=>{
      const api=await pdfLibrary();
      const task=api.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,useSystemFonts:true,useWasm:false,disableAutoFetch:true});
      task.onPassword=()=>task.destroy();
      return await task.promise;
    })();
    active={hash,promise};try{return await promise;}catch{active=null;throw Error('The PDF could not be read. Upload an unlocked PDF that opens in your browser.');}
  }
  async function readAmendment(file,hash,model){
    const pdf=await openPDF(file,hash),pages=[];
    for(let page=1;page<=pdf.numPages;page++)pages.push(await readPageText(await pdf.getPage(page)));
    return {extraction:R.extractTerms(pages,model),pageCount:pdf.numPages,hasText:pages.some(p=>p.trim())};
  }
  function billImpact(a,approved,model){
    const docs=approved?model.docs.filter(d=>d.contract_id===a.doc.contract_id&&d.salesforce_account_id===a.doc.salesforce_account_id).map(d=>({...d,terms:model.terms.get(d.document_id)})):[];
    const base=docs.find(d=>d.document_id===a.values.parent);
    return '<section class="bill-impact" aria-label="Next bill impact"><h2>'+(approved?'Approved bill impact':'Next bill preview')+'</h2>'+
      (a.example?'<p class="hint">Test source. Excluded from operational billing.</p>':'')+a.lines.map(l=>{
        const hold=l.type==='Platform'&&base&&R.cadenceReview(docs,base,R.day(l.start),R.day(l.end));
        if(hold)return '<p>'+esc(hold)+'</p>';
        return '<div class="bill-period"><strong>'+esc(l.type)+'</strong> / '+esc(l.start)+' through '+esc(R.iso(R.day(l.end)-1))+'</div><div class="impact-numbers">'+
          [['Before',l.before],['After',l.after],['Change',l.after-l.before]].map(([k,n])=>'<div><span>'+k+'</span><b>'+(k==='Change'&&n>0?'+':'')+R.usd(n)+'</b></div>').join('')+'</div><p class="hint">'+esc(l.detail)+'</p>';
      }).join('')+'</section>';
  }
  function readForm(form){
    return Object.fromEntries(['customer','parent','document','signed','effective','until','fee','allowance','rate','units','page','clause'].map(k=>[k,form.elements.namedItem(k).value.trim()]));
  }
  function reviewScreen(item,model,url,draftKey){
    const saved=item.approval,x=item.extraction||{found:{},quotes:{}};
    if(saved&&draftKey)storeDraft(draftKey,null);
    const draft=draftKey&&!saved&&readDraft(draftKey);
    const v=saved?.values||draft||{...x.found,customer:item.customer||x.found.customer,effective:item.effective||x.found.effective};
    const mark=saved?' disabled':'';
    const sourceQuote=(key)=>{
      const q=x.quotes[key];return q?'<small class="field-citation">Page '+q.page+' / '+esc(q.text)+'</small>':'';
    };
    const field=(key,type='text')=>'<label>'+labels[key]+'<input name="'+key+'" type="'+type+'" value="'+esc(v[key])+'" '+(['signed','document','effective'].includes(key)?'required':'')+(key==='fee'||key==='rate'?' inputmode="decimal"':key==='allowance'?' inputmode="numeric"':'')+mark+'>'+sourceQuote(key)+'</label>';
    const select=(name,label,opts,value)=>'<label>'+label+'<select name="'+name+'" required'+mark+'><option value="">Select '+label.toLowerCase()+'</option>'+opts.map(([id,name])=>'<option value="'+esc(id)+'"'+(id===value?' selected':'')+'>'+esc(name)+'</option>').join('')+'</select></label>';
    const accounts=[...model.accounts].map(([id,a])=>[id,a.AccountName]);
    const orders=model.docs.filter(d=>d.document_type==='order_form').map(d=>[d.document_id,d.document_id+' / '+model.accounts.get(d.salesforce_account_id)?.AccountName]);
    const cite=v.page??x.quotes.fee?.page??x.quotes.allowance?.page??x.quotes.rate?.page??1;
    const clause=v.clause??x.quotes.fee?.text??x.quotes.allowance?.text??x.quotes.rate?.text??'';
    const jump=(target,label)=>'<button type="button" class="review-jump" aria-controls="'+target+'">'+label+'</button>';
    return '<div class="op-return"><a href="#contracts">Contract register</a></div><div class="op-heading"><div><h1 tabindex="-1">Amendment review</h1><p>'+esc(item.name)+'</p></div><b class="op-badge'+(saved?'':' needs')+'">'+(saved?'Approved':'Awaiting review')+'</b></div>'+
      '<div class="review-spread"><section class="pdf-sheet" id="reviewPDF"><div class="op-subhead"><h2 tabindex="-1">Signed PDF</h2><a href="'+esc(url)+'" target="_blank" rel="noopener">Open original</a>'+jump('reviewTerms','Review terms')+'</div>'+
      '<div class="pdf-controls"><button type="button" id="pdfPrevious" aria-label="Previous PDF page">Previous</button><span id="pdfPosition" role="status"></span><button type="button" id="pdfNext" aria-label="Next PDF page">Next</button></div>'+
      '<details class="pdf-page-text"><summary id="pageTextLabel">Page text</summary><div id="signedPageText" role="region" aria-labelledby="pageTextLabel pdfPosition" tabindex="0"></div></details><div class="pdf-mount"><canvas id="signedPage" role="img" aria-label="Signed PDF page"></canvas></div></section>'+
      '<section class="term-sheet" id="reviewTerms"><div class="op-subhead"><h2 tabindex="-1">Extracted terms</h2>'+jump('reviewPDF','View signed PDF')+'</div><p class="hint">'+(saved?'Approved by '+esc(saved.reviewer)+' on '+esc(saved.at.slice(0,10))+'.':draft?'Unapproved edits restored. Check the values against the signed page before approval.':item.hasText?'Check the suggested values against the signed page. Fill missing terms and leave unchanged prices blank.':'This PDF has no readable text layer. Transcribe the signed values and cite their page.')+'</p>'+
      '<form id="amendmentReview">'+
      (saved?billImpact(saved,true,model)+'<a class="op-button" href="#billing/amendments">View in Billing</a>':'')+
      '<details class="review-section" '+(!v.customer||!v.parent||!v.document||!v.signed?'open':'')+'><summary>'+esc(model.accounts.get(v.customer)?.AccountName||'Customer and original order')+(v.parent?' / '+esc(v.parent):'')+'</summary>'+
      select('customer','Customer',accounts,v.customer)+select('parent','Original order',orders,v.parent)+field('document')+field('signed','date')+'</details>'+
      '<div class="extracted-values">'+field('effective','date')+['fee','allowance','rate'].filter(k=>v[k]).map(k=>field(k)).join('')+'</div>'+
      '<details class="review-section" '+(!v.fee&&!v.allowance&&!v.rate||v.until?'open':'')+'><summary>Additional terms and expiry</summary>'+
      ['fee','allowance','rate'].filter(k=>!v[k]).map(k=>field(k)).join('')+field('until','date')+'<small>Leave the end blank when the change runs through the original order term.</small></details>'+
      '<label id="unitsLabel">Runs assumed for the usage preview<input name="units" inputmode="numeric" value="'+esc(v.units)+'"'+mark+'></label>'+
      '<details class="review-section" '+(!clause||!cite?'open':'')+'><summary>Source citation'+(cite?', page '+esc(cite):'')+'</summary><div class="paired-fields citation"><label>Source page<input name="page" type="number" min="1" max="'+item.pageCount+'" value="'+esc(cite)+'" required'+mark+'></label><label>Clause or quoted text<input name="clause" value="'+esc(clause)+'" required'+mark+'></label></div></details>'+
      (saved?'':'<div id="impactPreview" aria-live="polite"></div><label>Reviewer<input name="reviewer" maxlength="100" autocomplete="name" value="'+esc(v.reviewer)+'" required></label><label class="confirm-signed"><input name="confirm" type="checkbox" autocomplete="off" required> I verified the signatures, dates and billing terms, including any expiry or additional charges.</label><button class="primary" id="approveAmendment">Approve amendment</button>')+'</form></section></div>';
  }
  function bindReview(item,model,history,draftKey){
    const form=document.getElementById('amendmentReview'),preview=document.getElementById('impactPreview'),canvas=document.getElementById('signedPage');
    const citedPage=Number(form.elements.page.value);
    let pageNo=Number.isInteger(citedPage)&&citedPage>=1&&citedPage<=item.pageCount?citedPage:1,renderID=0,task;
    for(const button of document.querySelectorAll('.review-jump')){
      button.onclick=()=>{
        const target=document.getElementById(button.getAttribute('aria-controls'));
        target.querySelector('h2').focus({preventScroll:true});
        target.scrollIntoView({block:'start'});
      };
    }
    async function paint(){
      const id=++renderID,position=document.getElementById('pdfPosition'),transcript=document.getElementById('signedPageText');
      const unreadable='Page text could not be read. Inspect the signed page image or open the original PDF.';
      document.getElementById('pdfPrevious').disabled=pageNo<=1;
      document.getElementById('pdfNext').disabled=pageNo>=item.pageCount;
      position.textContent='Page '+pageNo+' of '+item.pageCount;
      canvas.setAttribute('aria-label','Signed PDF image, page '+pageNo+' of '+item.pageCount);
      transcript.textContent='Reading page text…';
      task?.cancel();
      try{
        const pdf=await openPDF(item.file,item.hash),page=await pdf.getPage(pageNo);
        if(!canvas.isConnected||id!==renderID)return;
        const viewport=page.getViewport({scale:1});
        const scaled=page.getViewport({scale:Math.min(2,1100/viewport.width,1650/viewport.height)});
        canvas.width=Math.ceil(scaled.width);canvas.height=Math.ceil(scaled.height);
        task=page.render({canvas,viewport:scaled});
        const [drawn,words]=await Promise.allSettled([task.promise,readPageText(page)]);
        if(!canvas.isConnected||id!==renderID)return;
        transcript.textContent=words.status==='rejected'?unreadable:words.value||'This page has no readable text layer. Inspect the signed page image or open the original PDF.';
        if(drawn.status==='rejected')position.textContent='Use Open original to inspect page '+pageNo+'.';
      }catch(e){
        if(!canvas.isConnected||id!==renderID)return;
        position.textContent='Use Open original to inspect page '+pageNo+'.';transcript.textContent=unreadable;
      }
    }
    document.getElementById('pdfPrevious').onclick=()=>{pageNo--;paint();};
    document.getElementById('pdfNext').onclick=()=>{pageNo++;paint();};
    paint();
    function update(){
      const v=readForm(form);
      document.getElementById('unitsLabel').hidden=!v.allowance&&!v.rate;
      if(!preview)return;
      const approve=document.getElementById('approveAmendment');
      try{preview.innerHTML=billImpact(R.calculateChange(model,item,v,history),false);approve.disabled=!form.elements.confirm.checked||!form.elements.reviewer.value.trim();}
      catch(e){preview.textContent=e.message;approve.disabled=true;}
    }
    function edited(event){
      if(preview&&draftKey&&event.target!==form.elements.confirm){
        const values=new FormData(form);
        values.delete('confirm');
        storeDraft(draftKey,Object.fromEntries(values));
      }
      update();
    }
    form.addEventListener('input',edited);
    form.addEventListener('change',edited);
    form.elements.customer.onchange=()=>{
      const orders=model.docs.filter(d=>d.document_type==='order_form'&&d.salesforce_account_id===form.elements.customer.value);
      form.elements.parent.value=orders.length===1?orders[0].document_id:'';
    };
    form.elements.page.onchange=()=>{
      const field=form.elements.page,n=Number(field.value);
      field.closest('details').querySelector('summary').textContent='Source citation'+(field.value?', page '+field.value:'');
      if(Number.isInteger(n)&&n>=1&&n<=item.pageCount){pageNo=n;paint();}
    };
    update();
  }
  Object.assign(R,{readAmendment,billImpact,readAmendmentForm:readForm,reviewScreen,bindReview});
})();
