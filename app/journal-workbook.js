'use strict';
(() => {
  const R=globalThis.Replay;
  const accounts={'1150':'Unbilled usage receivable','1160':'Platform contract asset','2200':'Deferred platform revenue','4000':'Platform revenue','4010':'Usage revenue'};
  const dollars=cents=>cents/100;
  const n=(value,style)=>({value,style});
  const f=(formula,value,style='calc')=>({formula,value,style});
  const cell=(value,style='text')=>n(value,style);
  const accountLabel=code=>code+' · '+accounts[code];
  const excelDay=day=>day+25569;
  const xml=value=>String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
  const letter=i=>String.fromCharCode(65+i);

  // Preserve numeric/formula cells and their calculated values for offline Excel viewers.
  function writeSheet(template,rows,merges,links,breaks) {
    const styles=globalThis.JournalTemplate.styles;
    const data=rows.map(({values,height},i)=>{
      const body=values.map((c,j)=>{
        if(!c)return '';
        const ref=letter(j)+(i+1), numeric=typeof c.value==='number';
        if(numeric&&!Number.isFinite(c.value))throw Error('Invalid workbook value at '+ref);
        const formula=c.formula?'<x:f>'+xml(c.formula)+'</x:f>':'';
        if(!numeric&&!formula)return '<x:c r="'+ref+'" s="'+styles[c.style]+'" t="inlineStr"><x:is><x:t xml:space="preserve">'+xml(c.value)+'</x:t></x:is></x:c>';
        return '<x:c r="'+ref+'" s="'+styles[c.style]+'"'+(numeric?'':' t="str"')+'>'+formula+'<x:v>'+xml(c.value)+'</x:v></x:c>';
      }).join('');
      return '<x:row r="'+(i+1)+'" ht="'+height+'" customHeight="1">'+body+'</x:row>';
    }).join('');
    const merged='<x:mergeCells count="'+merges.length+'">'+merges.map(ref=>'<x:mergeCell ref="'+ref+'"/>').join('')+'</x:mergeCells>';
    const hyperlinks=links.length?'<x:hyperlinks>'+links.map(([ref,to])=>'<x:hyperlink ref="'+ref+'" location="'+xml(to)+'"/>').join('')+'</x:hyperlinks>':'';
    const pageBreaks=breaks.length?'<x:rowBreaks count="'+breaks.length+'" manualBreakCount="'+breaks.length+'">'+breaks.map(row=>'<x:brk id="'+(row-1)+'" max="16383" man="1"/>').join('')+'</x:rowBreaks>':'';
    const replaced=template.replace(/<x:sheetData>[\s\S]*?<\/x:sheetData>/,()=>'<x:sheetData>'+data+'</x:sheetData>'+merged+hyperlinks);
    return replaced.replace('<x:sheetViews>','<x:sheetPr><x:pageSetUpPr fitToPage="1"/></x:sheetPr><x:dimension ref="A1:'+letter(rows[3].values.length-1)+rows.length+'"/><x:sheetViews>')
      .replace('</x:worksheet>','<x:pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>'+pageBreaks+'</x:worksheet>');
  }
  function sheet(title,subtitle,instruction,headings) {
    const rows=[],merges=[],links=[],breaks=[],last=letter(headings.length-1);
    function add(values,height=24){rows.push({values,height});return rows.length;}
    function band(text,style,height) {
      const at=add([cell(text,style)],height);
      merges.push('A'+at+':'+last+at);
      return at;
    }
    band(title,'title',36);band(subtitle,'sub',24);band(instruction,'sub',26);
    add(headings.map(h=>cell(h,'head')),30);
    return {rows,merges,links,breaks,add,band};
  }
  function reader(data,cutoff) {
    const indexes=new Map();
    return (row,table)=>{
      const ids=row.refs.find(ref=>ref.table===table)?.ids||[];
      if(!ids.length)return [];
      if(!indexes.has(table)){
        const records=table==='product_usage'?data[table].filter(m=>R.timestamp(m.ingested_at)<=R.timestamp(cutoff)):data[table];
        indexes.set(table,new Map(records.map(record=>[R.sourceRows([record],R.keys[table])[0],record])));
      }
      return ids.map(id=>{
        const record=indexes.get(table).get(id);
        if(!record)throw Error('Missing workbook evidence in '+table+'.csv: '+id);
        return record;
      });
    };
  }
  const signed=doc=>doc.document_id+', p. '+doc.terms.page+' '+doc.terms.clause;
  function sumRows(rows) {
    const ranges=[];
    for(const row of rows){
      const last=ranges.at(-1);
      if(last&&last.end+1===row)last.end=row;
      else ranges.push({start:row,end:row});
    }
    // Range sums scale to long GL extracts without hitting Excel's argument limit.
    return ranges.map(({start,end})=>start===end?'B'+start:'SUM(B'+start+':B'+end+')').join('+')||'0';
  }
  const amountOf=rows=>R.sum(rows,row=>row.value);
  const byAmount=(value,index)=>({value,index});
  const plus=rows=>sumRows(rows.map(r=>r.index));
  // Excel addresses marked @ point into the source appendix, after all finding summaries.
  function sourceAppendix(month) {
    const rows=[],start=R.day(month+'-01'),end=R.addMonth(start,1);
    const add=(values,height=24)=>{rows.push({values,height});return '@'+rows.length;};
    const band=text=>add([cell(text,'group')],28);
    const headers=(...names)=>add(names.map(name=>cell(name,'head')),28);
    band('Source inputs');
    headers('Period','', 'From','Until (exclusive)','Source');
    const periodCells=[cell('Service month'),null,n(excelDay(start),'date'),null,cell('Monthly close configuration · verified/run.json','note')];
    const period=add(periodCells);
    periodCells[3]=f('DATE(YEAR(C'+period+'),MONTH(C'+period+')+1,1)',excelDay(end),'dateCalc');
    function append(s) {
      const offset=s.rows.length;
      const resolve=str=>str.replace(/@([0-9]+)/g,(_,i)=>offset+Number(i));
      s.breaks.push(offset+1);
      for(const r of rows){
        const i=s.add(r.values,r.height);
        if(r.values.length===1)s.merges.push('A'+i+':E'+i);
      }
      for(const r of s.rows)for(const c of r.values)if(c?.formula){
        c.formula=resolve(c.formula);
        if(c.sourceRow)c.value=Number(resolve(c.sourceRow));
      }
      s.links=s.links.map(([ref,to])=>[resolve(ref),resolve(to)]);
    }
    return {add,band,headers,period,append};
  }
  const sourceSum=rows=>rows.length?'SUM(B'+rows[0]+':B'+rows.at(-1)+')':'0';
  function supportBlock(s,row,get,month,reclass,src,cutoff) {
    const heading=s.band(row.id+'    '+row.name+'   /   '+row.type,'group',28);
    if(heading>5)s.breaks.push(heading);
    const sourceHeading=src.band(row.id+'    '+row.name+'   /   Source inputs');
    s.links.push(['A'+heading,"'Support'!A"+sourceHeading],['A'+sourceHeading,"'Support'!A"+heading]);
    const start=R.day(month+'-01'),end=R.addMonth(start,1);
    const termRows=new Map(get(row,'verified/terms').map(t=>[t.document_id,t]));
    const docs=get(row,'contract_register').map(doc=>({...doc,terms:termRows.get(doc.document_id)}));
    const base=docs.find(doc=>doc.document_type==='order_form'),gl=get(row,'netsuite_gl_detail');
    // Every term below uses real Excel date inputs. Service ends are exclusive.
    src.headers('Signed term','Value','Effective from','Until (exclusive)','Source');
    const units=row.type==='Usage';
    const terms=docs.filter(d=>units?d.terms.allowance_runs:(d===base||d.terms.increment_usd)).map(doc=>{
      const from=R.day(doc.effective_from),to=R.day(doc.effective_to);
      const amount=units?R.integer(doc.terms.allowance_runs):dollars(R.cents(doc===base?doc.terms.annual_usd:doc.terms.increment_usd));
      const index=src.add([cell(units?'Allowance term':doc===base?'Annual platform fee':'Amendment increment'),n(amount,units?'integer':'money'),
        n(excelDay(from),'date'),n(excelDay(to),'date'),cell(signed(doc),'note')]);
      return {doc,from,to,amount,index};
    });
    const baseTerm=terms.find(term=>term.doc===base);
    const from='C'+src.period,until='D'+src.period;
    const overlap=(a,b)=>'MAX(0,MIN('+b.join(',')+')-MAX('+a.join(',')+'))';
    const activeDays=t=>overlap([...new Set([from,'C'+baseTerm.index,'C'+t.index])],[...new Set([until,'D'+baseTerm.index,'D'+t.index])]);
    const line=(label,value,source,days,basis,highlight=false)=>{
      const height=Math.max(24,Math.ceil(String(source).length/68)*15+8,Math.ceil(label.length/34)*15+8);
      const index=s.add([cell(label,highlight?'label':'text'),value,days??null,basis??null,cell(source,'note')],height);
      return index;
    };
    const raw=(label,value,source,style='money')=>byAmount(value,line(label,n(value,style),source));
    const calculated=(label,formula,value,source,style='calc')=>byAmount(value,line(label,f(formula,value,style),source,undefined,undefined,style==='total'));
    const sourceLine=l=>l['Document Number']+' · '+l['Internal ID']+' / '+l['Line ID'];
    function posted(account,label,revenue) {
      const lines=gl.filter(l=>l['Account Number']===account);
      if(lines.length)src.headers('GL posting','Signed movement','Debit','Credit','Source record');
      const inputs=lines.map(l=>{
        const debit=R.cents(l.Debit),credit=R.cents(l.Credit),value=dollars((credit-debit)*(revenue?1:-1));
        const cells=[cell('GL posting · '+account),null,n(dollars(debit),'money'),n(dollars(credit),'money'),cell('netsuite_gl_detail.csv · '+sourceLine(l),'note')];
        const at=src.add(cells);
        cells[1]=f(revenue?'D'+at+'-C'+at:'C'+at+'-D'+at,value);
        return {at,value};
      });
      const value=dollars(R.sum(inputs,i=>Math.round(i.value*100)));
      return calculated(label,'ROUND('+sourceSum(inputs.map(i=>i.at))+',2)',value,lines.length?'Account '+account+' · '+(revenue?'credits less debits.':'debits less credits.'):'netsuite_gl_detail.csv · No '+account+' posting for this customer and period through cutoff.');
    }
    let earned;
    if(units) {
      const days=line('Days in service month',f(until+'-'+from,end-start,'runs'),'Calendar days in the exported service month.');
      const spanOf=t=>Math.max(0,Math.min(end,baseTerm.to,t.to)-Math.max(start,baseTerm.from,t.from));
      // A short amendment may expire before the next one. For several amendments,
      // show each day's controlling signed term instead of assuming adjacent windows.
      let calendar=[];
      if(terms.length>2){
        src.headers('Allowance calendar','Active term row','Service date','Effective from','Basis');
        for(let day=start;day<end;day++){
          const date='C'+src.period+'+'+(day-start);
          const cells=[cell('Signed allowance by day'),null,f(date,excelDay(day),'dateCalc'),null,cell('Last applicable signed allowance within the order term.','note')];
          const at=src.add(cells);
          const validDate='C'+at+'>=C'+baseTerm.index+',C'+at+'<D'+baseTerm.index;
          const insideBase=day>=baseTerm.from&&day<baseTerm.to;
          const active=insideBase?terms.filter(t=>day>=t.from&&day<t.to).at(-1):null;
          const last=terms.at(-1).index;
          const starts='C'+terms[0].index+':C'+last,ends='D'+terms[0].index+':D'+last;
          const latest='SUMPRODUCT(MAX(('+starts+'<=C'+at+')*('+ends+'>C'+at+')*'+starts+'))';
          cells[3]=f('IF(AND('+validDate+'),'+latest+',"Outside term")',active?excelDay(active.from):'Outside term','dateCalc');
          cells[1]=f('IFERROR(LOOKUP(2,1/(('+starts+'=D'+at+')*('+ends+'>C'+at+')),ROW('+starts+')),0)',0,'runs');
          calendar.push({at,active});
          // Cache the final worksheet row number when the source appendix is placed.
          if(active)cells[1].sourceRow=active.index;
        }
      }
      const allowanceRows=terms.map(t=>{
        let formula=activeDays(t),span=spanOf(t);
        if(calendar.length){
          formula='COUNTIF(B'+calendar[0].at+':B'+calendar.at(-1).at+',ROW(B'+t.index+'))';
          span=calendar.filter(c=>c.active===t).length;
        }else if(terms.length===2){
          const amendment=terms.find(term=>term!==baseTerm);
          const amendedDays='IF(C'+amendment.index+'>=C'+baseTerm.index+','+activeDays(amendment)+',0)';
          const applied=amendment.from>=baseTerm.from?spanOf(amendment):0;
          if(t===baseTerm){formula+='-'+amendedDays;span-=applied;}
          else {formula=amendedDays;span=applied;}
        }
        return line('Signed monthly allowance',f('B'+t.index,t.amount,'runs'),signed(t.doc),f(formula,span,'runs'));
      });
      const weighted=allowanceRows.map(i=>'B'+i+'*C'+i).join('+')||'0';
      const allowance=calculated('Included runs for service period','ROUND(('+weighted+')/B'+days+',0)',row.allowance,'Weight each signed allowance by its active days. Round once to whole runs.','runs');
      const byWorkspace=new Map();
      for(const m of get(row,'product_usage')){
        if(!byWorkspace.has(m.product_account_id))byWorkspace.set(m.product_account_id,[]);
        byWorkspace.get(m.product_account_id).push(m);
      }
      if(byWorkspace.size)src.headers('Meter input','Runs','Service date','','Workspace and source record');
      const workspaceInputs=[...byWorkspace].map(([id,records])=>{
        const inputs=records.map(m=>src.add([cell('Meter record'),n(R.integer(m.units),'integer'),n(excelDay(R.day(m.service_date)),'date'),null,
          cell('product_usage.csv · '+id+' · '+m.record_id,'note')]));
        const first=inputs[0],last=inputs.at(-1),dates='C'+first+':C'+last;
        const total='SUMIFS(B'+first+':B'+last+','+dates+',">="&MAX('+from+',C'+baseTerm.index+'),'+dates+',"<"&MIN('+until+',D'+baseTerm.index+'))';
        return calculated('Metered runs · workspace',total,R.sum(records,m=>R.integer(m.units)),id+' · '+records.length+' verified meter records in the source appendix.','runs');
      });
      if(amountOf(workspaceInputs)!==row.units)throw Error('Metered runs differ for '+row.id);
      const metered=calculated('Verified workflow runs',plus(workspaceInputs),row.units,'Deduplicate active record IDs and combine mapped workspaces before applying the allowance.','runs');
      const excess=calculated('Excess runs','MAX(0,B'+metered.index+'-B'+allowance.index+')',Math.max(0,row.units-row.allowance),'Verified workflow runs above the service-period allowance.','runs');
      const rate=raw('Signed overage rate',row.price/1e6,docs.filter(d=>d.terms.rate_usd&&R.rate(d.terms.rate_usd)===row.price).map(signed).join(' / ')+' · USD per excess run.','rate');
      const concessions=get(row,'verified/decisions').filter(d=>d.type==='approved').map(d=>raw('Approved concession',dollars(R.cents(d.amount_usd)),'billing_followups.pdf · '+d.message+', p. '+d.page));
      earned=calculated('Earned usage revenue','ROUND(B'+excess.index+'*B'+rate.index+',2)'+(concessions.length?'-('+plus(concessions)+')':''),dollars(R.overage(row.units,row.allowance,row.price)-Math.round(100*amountOf(concessions))),'Round metered overage to cents and deduct any approved concession.');
      const lines=get(row,'stripe_invoice_lines'),invoices=new Map(get(row,'stripe_invoices').map(i=>[i.id,i.number]));
      if(lines.length)src.headers('Invoice line','Net before credits','Gross issued','Discount','Source record');
      const invoiceInputs=lines.map(l=>{
        const gross=R.integer(l.amount),discount=R.integer(l.discount_amount);
        const cells=[cell('Issued invoice line'),null,n(dollars(gross),'money'),n(dollars(discount),'money'),
          cell('stripe_invoice_lines.csv · '+invoices.get(l.invoice_id)+' / '+l.id,'note')];
        const at=src.add(cells);
        cells[1]=f('C'+at+'-D'+at,dollars(gross-discount));return at;
      });
      const issued=new Map(get(row,'stripe_credit_notes').filter(note=>note.status==='issued'||(note.status==='void'&&note.voided_at&&R.timestamp(note.voided_at)>R.timestamp(cutoff))).map(note=>[note.id,note.number]));
      const credits=get(row,'stripe_credit_note_lines').filter(l=>issued.has(l.credit_note_id));
      if(credits.length)src.headers('Credit line','Issued amount','','','Source record');
      const creditInputs=credits.map(l=>src.add([cell('Issued credit line'),n(dollars(R.integer(l.amount)),'money'),null,null,
        cell('stripe_credit_note_lines.csv · '+issued.get(l.credit_note_id)+' / '+l.id,'note')]));
      calculated('Issued usage, net of credits','ROUND('+sourceSum(invoiceInputs)+'-'+sourceSum(creditInputs)+',2)',dollars(row.actual),
        'Finalized invoice lines less discounts and credits issued by cutoff. Compare with earned revenue.');
      const originalRuns=R.integer(base.terms.allowance_runs),originalDays=spanOf(baseTerm);
      const originalAllowance=R.roundRatio(originalRuns*originalDays,end-start);
      if(originalAllowance!==row.allowance&&lines.length){
        const originalTerm=allowanceRows[terms.indexOf(baseTerm)];
        const daysUsed=allowanceRows.map(i=>'C'+i).join('+');
        const allowed='ROUND(B'+originalTerm+'*('+daysUsed+')/B'+days+',0)';
        const gross='ROUND(MAX(0,B'+metered.index+'-'+allowed+')*B'+rate.index+',2)';
        const value=dollars(R.overage(row.units,originalAllowance,row.price)-Math.round(100*amountOf(concessions)));
        calculated('Usage at original allowance',gross+(concessions.length?'-('+plus(concessions)+')':''),value,signed(base)+' · Reprice the same runs using the original allowance.');
      }
    } else {
      const last=baseTerm.to;
      const earnedParts=[];
      for(const t of terms) {
        const isBase=t===baseTerm,active=Math.max(0,Math.min(t.to,end,last)-Math.max(t.from,start,baseTerm.from));
        const denom=isBase?365:t.to-t.from,amount=Math.round(t.amount*100);
        const term=line(isBase?'Signed annual platform fee':'Signed amendment increment',f('B'+t.index,t.amount),signed(t.doc),
          f(activeDays(t),active,'runs'),isBase?n(365,'integer'):f('D'+t.index+'-C'+t.index,denom,'runs'));
        const earlier=[];
        for(let p=R.day(R.iso(t.from).slice(0,7)+'-01');p<start;p=R.addMonth(p,1)){
          if(!earlier.length)src.headers('Prior allocation','Recognized','Month start','Until (exclusive)','Final-period rounding basis');
          const next=R.addMonth(p,1),priorDays=Math.max(0,Math.min(t.to,next)-Math.max(t.from,p));
          const prior=R.roundRatio(amount*priorDays,denom);
          const cells=[cell('Prior allocation · '+R.iso(p).slice(0,7)),null,n(excelDay(p),'date'),n(excelDay(next),'date'),cell(signed(t.doc),'note')];
          const at=src.add(cells);
          const overlapDays=overlap(['C'+at,'C'+t.index],['D'+at,'D'+t.index]);
          cells[1]=f('ROUND(B'+term+'*'+overlapDays+'/D'+term+',2)',dollars(prior));
          earlier.push({at,prior});
        }
        const finalPeriod=last>start&&last<=end;
        const value=finalPeriod?amount-R.sum(earlier,m=>m.prior):R.roundRatio(amount*active,denom);
        const finalFormula='ROUND(B'+term+'-'+sourceSum(earlier.map(m=>m.at))+',2)';
        const regular='ROUND(B'+term+'*C'+term+'/D'+term+',2)';
        const formula='IF(AND(D'+baseTerm.index+'>'+from+',D'+baseTerm.index+'<='+until+'),'+finalFormula+','+regular+')';
        earnedParts.push(calculated(isBase?'Earned base platform fee':'Earned amendment increment',formula,dollars(value),
          'Signed amount × active days / basis days. The final period receives the remainder after prior rounded allocations.'));
      }
      earned=calculated('Earned platform revenue','ROUND('+plus(earnedParts)+',2)',dollars(Math.round(amountOf(earnedParts)*100)),'Base fee plus separately recognized amendments.');
    }
    const booked=posted(units?'4010':'4000',units?'Posted usage revenue':'Posted platform revenue',true);
    if(Math.round(100*earned.value)!==row.earned||Math.round(100*booked.value)!==row.posted)throw Error('Earned or posted amount differs for '+row.id);
    const revenue=calculated('Revenue adjustment','ROUND(B'+earned.index+'-B'+booked.index+',2)',dollars(row.rev),'Earned revenue less revenue already posted for this service month. Negative reduces revenue.','total');
    let asset,assetStart;
    if(reclass){
      assetStart=s.band(row.id+'    '+row.name+'   /   Contract asset presentation','group',28);
      s.links.push(['A'+assetStart,"'Support'!A"+sourceHeading]);
      const opening=get(row,'netsuite_opening_balances');
      function balance(account,label) {
        const records=opening.filter(x=>x['Account Number']===account);
        const value=R.sum(records,x=>R.cents(x['Debit Balance'])-R.cents(x['Credit Balance']));
        if(records.length)src.headers('Opening balance','Signed balance','Debit','Credit','Source record');
        const inputs=records.map(o=>{
          const debit=R.cents(o['Debit Balance']),credit=R.cents(o['Credit Balance']);
          const cells=[cell('Opening balance · '+account),null,n(dollars(debit),'money'),n(dollars(credit),'money'),
            cell('netsuite_opening_balances.csv · '+o['Source Reference']+' / '+account+' · '+o['As Of Date'],'note')];
          const at=src.add(cells);cells[1]=f('C'+at+'-D'+at,dollars(debit-credit));return at;
        });
        const prior=calculated('Opening '+label,sourceSum(inputs),dollars(value),'Account '+account+' · opening debits less opening credits.');
        const activity=posted(account,'Posted '+label+' movement',false);
        return calculated(label.charAt(0).toUpperCase()+label.slice(1)+' before adjustment','ROUND(B'+prior.index+'+B'+activity.index+',2)',dollars(Math.round((prior.value+activity.value)*100)),'Account '+account+' · debit balances are positive.');
      }
      const deferred=balance('2200','deferred revenue'),existing=balance('1160','contract asset');
      const target=calculated('Required contract asset','MAX(0,ROUND(B'+deferred.index+'+B'+existing.index+'+B'+revenue.index+',2))',Math.max(0,dollars(Math.round((deferred.value+existing.value+revenue.value)*100))),'Only the net debit contract balance after recognition is presented as an asset.');
      asset=calculated('Asset reclassification','ROUND(B'+target.index+'-B'+existing.index+',2)',Math.round((target.value-existing.value)*100)/100,'Required asset less the asset already on book. The offset is deferred revenue; the revenue effect is zero.','total');
    }
    return {heading,revenue,asset,assetStart};
  }
  R.journalWorkbook=async function journalWorkbook(report,data) {
    const period=report.month+'   |   Close cutoff '+report.cutoff+'   |   USD';
    const journal=sheet('Proposed journal entries',period,'Each row debits and credits the amount shown. Select a finding to trace its calculation.',['Finding','Customer','Proposed entry','Debit account','Credit account','Amount · USD','Revenue effect · USD']);
    const support=sheet('Journal entry support',period,'Select a finding heading for its source rows. Blue cells are inputs. Refresh the workspace for a different period, mapping or record set.',['Calculation or input','Value','Service days','Basis days','Source or calculation']);
    const entries=report.globalHold?[]:report.entries,get=reader(data,report.cutoff),byId=new Map(report.rows.map(r=>[r.id,r]));
    const sources=sourceAppendix(report.month);
    const blocks=new Map(),classes=new Set(entries.filter(e=>e.description==='Incremental contract-asset presentation').map(e=>e.finding));
    for(const entry of entries){
      const row=byId.get(entry.finding);
      if(!row||row.held)throw Error('Missing supported finding '+entry.finding);
      if(!blocks.has(row.id))blocks.set(row.id,supportBlock(support,row,get,report.month,classes.has(row.id),sources,report.cutoff));
      const block=blocks.get(row.id),isAsset=entry.description==='Incremental contract-asset presentation',proposed=isAsset?block.asset:block.revenue;
      if(Math.abs(Math.round(proposed.value*100))!==entry.amount)throw Error('Journal amount does not tie to '+row.id);
      const ref='Support!B'+proposed.index;
      const debit=accountLabel(entry.debit),credit=accountLabel(entry.credit);
      if(!accounts[entry.debit]||!accounts[entry.credit])throw Error('Unrecognized journal account for '+row.id);
      const pos=(isAsset?['1160','2200']:row.type==='Usage'?['1150','4010']:['2200','4000']).map(accountLabel);
      if((proposed.value>0?pos[0]:pos[1])!==debit||(proposed.value>0?pos[1]:pos[0])!==credit)throw Error('Journal accounts do not tie to '+row.id);
      const direction=(a,b,cached)=>f('IF('+ref+'=0,"",IF('+ref+'<0,"'+b+'","'+a+'"))',cached,'text');
      const i=journal.rows.length+1;
      const effect='IF(LEFT(E'+i+',1)="4",F'+i+',0)-IF(LEFT(D'+i+',1)="4",F'+i+',0)';
      const index=journal.add([cell(row.id,'link'),cell(row.name),cell(entry.description),direction(pos[0],pos[1],debit),direction(pos[1],pos[0],credit),f('ABS('+ref+')',dollars(entry.amount)),f(effect,isAsset?0:proposed.value)],36);
      journal.links.push(['A'+index,"'Support'!A"+(isAsset?block.assetStart:block.heading)]);
    }
    if(report.globalHold){
      const failed=report.controls.filter(c=>c.status==='Hold').map(c=>c.name).join(' / ');
      journal.band('Period on hold. No entries proposed.','group',30);
      support.band('Period on hold. Resolve the source checks in the monthly workspace before posting.','group',30);
      support.band(failed,'sub',Math.max(30,Math.ceil(failed.length/120)*15+8));
    } else {
      const sum=R.sum(entries,e=>e.amount),net=R.sum(entries,e=>(e.credit==='4000'||e.credit==='4010'?e.amount:0)-(e.debit==='4000'||e.debit==='4010'?e.amount:0));
      journal.add([cell('Totals','label'),null,null,null,cell('Debits = credits','label'),f(entries.length?'SUM(F5:F'+(4+entries.length)+')':'0',dollars(sum),'total'),f(entries.length?'SUM(G5:G'+(4+entries.length)+')':'0',dollars(net),'total')],28);
      if(!entries.length){journal.band('No supported adjustments for this service period.','sub',26);support.band('No journal entries proposed for this service period.','sub',26);}
      const holds=report.rows.filter(r=>r.held).length;
      const owners=report.workspaceCases.length;
      if(holds||owners){
        const pending=[];
        if(holds)pending.push(holds+' customer charge'+(holds===1?'':'s')+' on hold');
        if(owners)pending.push(owners+' workspace'+(owners===1?'':'s')+' awaiting verified ownership');
        journal.band('Excluded from entries · '+pending.join(' · ')+'. See the monthly workspace.','sub',28);
      }
    }
    if(entries.length)sources.append(support);
    const zip=await globalThis.JSZip.loadAsync(globalThis.JournalTemplate.bytes,{base64:true});
    const book='xl/workbook.xml',metadata=zip.file(book);
    const xmlBook=(await metadata.async('string')).replace('</x:workbook>','<x:calcPr calcMode="auto" fullCalcOnLoad="1" calcOnSave="1"/></x:workbook>');
    zip.file(book,xmlBook,{date:metadata.date,createFolders:false});
    for(const [i,s] of [journal,support].entries()){
      const name='xl/worksheets/sheet'+(i+1)+'.xml',original=zip.file(name);
      zip.file(name,writeSheet(await original.async('string'),s.rows,s.merges,s.links,s.breaks),{date:original.date,createFolders:false});
    }
    return zip.generateAsync({type:'uint8array',compression:'DEFLATE'});
  };
})();
