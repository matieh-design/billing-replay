'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
require('../app/input.ts');
require('../app/controls.ts');
require('../app/close.ts');
for (const file of ['outputs', 'prebill', 'actions', 'pipelines','amendments']) require('../app/' + file + '.js');
const R = globalThis.Replay;

// Make a one-page PDF in memory so even the browser's evidence tests need no checked-in files.
function pdf(lines) {
  const stream = lines.map((s,i) => 'BT /F 10 Tf 35 ' + (720-i*14) + ' Td (' + s.replace(/[()\\]/g,'\\$&') + ') Tj ET').join('\n');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object,i) => { offsets.push(body.length); body += (i+1)+' 0 obj\n'+object+'\nendobj\n'; });
  const xref = body.length;
  body += 'xref\n0 '+offsets.length+'\n0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) body+=String(offset).padStart(10,'0')+' 00000 n \n';
  return Buffer.from(body+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
}

function scenario(month='2025-04',options={}) {
  const {rate=0.25, invoiceRate=0.5, allowance=12, revisedAllowance=24, dailyUnits=3, annual=false}=options;
  const start=R.day(month+'-01'), end=R.addMonth(start,1), days=end-start;
  const first=R.iso(start), next=R.iso(end), last=R.iso(end-1), signed=R.iso(start-1);
  const dateTime=d=>d+'T12:00:00Z';
  const posting=d=>new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(dateTime(d)));
  const middle=R.iso(start+Math.floor(days/2)), cutoff=dateTime(R.iso(end+2)), through=R.iso(R.addMonth(start,12));
  const tag='unit-'+month, accountId=tag+'-crm', ns=tag+'-erp', stripeId=tag+'-billing', workspace=tag+'-workspace';
  const name='Generated account '+month, order=tag+'-order', amendment=tag+'-terms';
  const data=Object.fromEntries(Object.keys(R.schema).map(k=>[k,[]]));
  const documents=new Map(), hashes={}, conf={month,cutoff,label:'Generated QA period',example:false};
  const annualFee=365, fee=annual?annualFee:annualFee/12;
  const add=(k,v)=>data[k].push(v);
  add('salesforce_accounts',{AccountId:accountId,AccountName:name,StripeCustomerId__c:stripeId,NetSuiteCustomerInternalId__c:ns});
  add('product_account_mapping',{product_account_id:workspace,salesforce_account_id:accountId,effective_from:first,mapping_updated_at:dateTime(signed)});
  function addDocument(id,type,effective,parent,terms) {
    const filename=id+'.pdf', key='contracts/'+filename;
    const bytes=pdf([id, 'Signed test terms for '+name]); documents.set(key,bytes);
    hashes[key]=crypto.createHash('sha256').update(bytes).digest('hex');
    add('contract_register',{document_id:id,contract_id:tag,salesforce_account_id:accountId,document_type:type,document_filename:filename,signed_at:dateTime(signed),effective_from:effective,effective_to:through,supersedes_document_id:parent,billing_loaded_at:dateTime(signed)});
    add('verified/terms',{document_id:id,effective_from:effective,effective_to:through,page:'1',clause:'Terms',pdf_sha256:hashes[key],...terms});
  }
  addDocument(order,'order_form',first,'',{cadence:annual?'annual':'monthly',invoice_usd:fee.toFixed(2),annual_usd:annualFee.toFixed(2),allowance_runs:allowance,rate_usd:rate.toFixed(2)});
  if(revisedAllowance !== null) addDocument(amendment,'amendment',middle,order,{allowance_runs:revisedAllowance});
  for(let i=0;i<days;i++){
    const day=R.iso(start+i), batch=tag+'-batch-'+i;
    add('product_usage',{record_id:tag+'-event-'+i,sku:'WORKFLOW_RUN',product_account_id:workspace,service_date:day,units:dailyUnits,record_status:'active',batch_id:batch,ingested_at:dateTime(day)});
    add('usage_batch_controls',{service_date:day,batch_id:batch,distinct_active_record_count:1,active_units_total:dailyUnits,extracted_at:dateTime(day)});
  }
  for(const code of ['1100','1150','1160','2200']) add('netsuite_opening_balances',{'Customer Internal ID':ns,'Account Number':code,'As Of Date':signed,'Debit Balance':'0','Credit Balance':'0','Source Reference':'test opening'});
  const included=Math.round((allowance*Math.floor(days/2)+(revisedAllowance??allowance)*Math.ceil(days/2))/days);
  const excess=Math.max(0,days*dailyUnits-included);
  const expectedUsage=Math.round(excess*rate*100), issuedUsage=Math.round(excess*invoiceRate*100);
  function journal(id,date,debit,credit,cents,source='',plan=''){
    for(const [i,code] of [debit,credit].entries())add('netsuite_gl_detail',{'Internal ID':id,'Line ID':i+1,'Document Number':id,'Date':date,'Posting Period':posting(date),
      'Account Number':code,'Customer Internal ID':ns,Debit:i?'0':(cents/100).toFixed(2),Credit:i?(cents/100).toFixed(2):'0','Created At':dateTime(date),'External Source ID':source,'Revenue Plan ID':plan});
  }
  function invoice(kind,amount,unit,qty,issued,to,contra,product){
    const id=tag+'-'+kind;
    add('stripe_invoices',{id,number:id,customer_id:stripeId,status:'open',created:dateTime(issued),finalized_at:dateTime(issued),total:amount,subtotal:amount,total_discount_amount:0,currency:'usd'});
    add('stripe_invoice_lines',{id:id+'-line',invoice_id:id,product_id:product,period_start:first,period_end:to,amount,quantity:qty,unit_amount_decimal:unit,discount_amount:0});
    journal(id,issued,'1100',contra,amount,id);
  }
  invoice('base',Math.round(fee*100),Math.round(fee*100),1,first,annual?through:next,'2200','prod_platform');
  invoice('usage',issuedUsage,invoiceRate*100,excess,next,next,'1150','prod_workflow_run');
  journal('usage-accrual',last,'1150','4010',issuedUsage);
  journal('base-recognition',last,'2200','4000',days*100,'','test-plan');
  add('netsuite_revenue_plan_detail',{'Revenue Plan ID':'test-plan','Revenue Element ID':'test-element','Customer Internal ID':ns,'Source Document ID':order,'Plan Type':'Actual','Posting Period':posting(last),'Recognized Amount':days.toFixed(2),'Journal Internal ID':'base-recognition','Plan Updated At':dateTime(last)});
  for(const key of Object.keys(data).filter(k=>!k.includes('/') && k!=='product_usage')) add('verified/source_counts',{source:key,expected_rows:data[key].length});

  const files={'verified/run.json':JSON.stringify(conf)};
  for(const [key,records] of Object.entries(data)){
    const cols=R.schema[key].split('|');
    files[key+'.csv']=R.csv([cols,...records.map(row=>cols.map(col=>row[col]??''))]);
  }
  return {month,conf,first,next,last,middle,days,through,accountId,ns,stripeId,workspace,name,order,amendment,fee:Math.round(fee*100),rate,invoiceRate,allowance,revisedAllowance,included,excess,dailyUnits,expectedUsage,issuedUsage,bundle:{files,hashes},documents};
}

function writeScenario(folder,s) {
  for(const [name,contents] of [...Object.entries(s.bundle.files),...s.documents]) {
    const file=path.join(folder,name);
    fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,contents);
  }
}
function modify(s, change) {
  const bundle=structuredClone(s.bundle), data=R.read(bundle);
  change(data,bundle);
  for (const [k,rows] of Object.entries(data)) {
    const cols=R.schema[k].split('|');
    bundle.files[k+'.csv']=R.csv([cols,...rows.map(row=>cols.map(c=>row[c]??''))]);
  }
  return bundle;
}

function draft(s,bundle=s.bundle) {
  const copy=structuredClone(bundle);
  const cols='line_id document_id state customer_id kind service_start service_end_exclusive quantity unit_usd amount_usd recorded_at'.split(' ');
  copy.files['draft_run.json']=JSON.stringify({service_month:s.month,as_of:s.conf.cutoff,complete_snapshot:true,expected_line_count:2,example:false});
  delete copy.files['verified/run.json'];
  copy.files['billing_lines.csv']=R.csv([cols,
    ['base','issued-base','issued',s.stripeId,'platform',s.first,s.next,1,s.fee/100,s.fee/100,s.first+'T12:00:00Z'],
    ['usage','draft-usage','draft',s.stripeId,'usage',s.first,s.next,s.excess,s.invoiceRate,s.issuedUsage/100,s.conf.cutoff]]);
  return copy;
}
module.exports={scenario,pdf,writeScenario,modify,draft,R};
