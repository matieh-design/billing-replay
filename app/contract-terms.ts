import type { SourceBundle, SourceRow, SourceTables } from './input.ts';
import { addMonth, cents, day, integer, iso, rate, roundRatio, sum } from './units.ts';

type ContractRecord = SourceTables['contract_register'][number];
type ContractDocument = ReturnType<typeof signedTerms>['docs'][number];
interface MonthWindow {start: number; end: number}
interface ContractContext extends MonthWindow {contracts: ContractRecord[]; terms: Map<string, SourceRow>}
interface BillablePeriod {start: string; end: string; kind: string; amount: number}
type PlatformCharge = Pick<BillablePeriod, 'start' | 'end'> & (
  | {kind: 'platform'; amount: number; recurringFee: number; documentId: string; hold?: never}
  | {kind: 'platform'; amount: null; hold: string; recurringFee?: never; documentId?: never}
  | {kind: 'upgrade'; amount: number; hold?: never}
);
interface CoveredPeriod {start: number; end: number; kind: string; amount: number; issued: number; spans: [number, number][]}
interface AllowanceTerm {from: string; through: string; runs: number; days: number}

const number = (n: number) => n.toLocaleString('en-US');
const each = (from: number,to: number) => Array.from({length:Math.max(0,to-from)},(_,i)=>from+i);
const inside = (d: number,a: number,b: number) => d >= a && d < b;
const overlaps = (a: number,b: number,c: number,d: number) => a < d && b > c;

export const overage=(units: number,allowance: number,price: number)=>roundRatio(Math.max(0,units-allowance)*price,10000);
export function coverageProblem(schedule: BillablePeriod[], lines: SourceRow[], issuedCredits: SourceRow[], usageMonth?: MonthWindow | null){
  const periods: CoveredPeriod[]=[];
  for(const slot of schedule){
    const start=day(slot.start),end=day(slot.end),same=periods.find(p=>p.start===start&&p.end===end);
    if(same)same.amount+=slot.amount;
    else periods.push({start,end,kind:slot.kind,amount:slot.amount,issued:0,spans:[]});
  }
  // A dated catch-up line belongs to its own interval inside the base platform period.
  periods.sort((a,b)=>(a.end-a.start)-(b.end-b.start));
  const credits=new Map<string, number>();
  for(const credit of issuedCredits){
    const line=lines.find(l=>l.id===credit.invoice_line_item_id);
    if(!line||day(credit.service_start)<day(line.period_start)||day(credit.service_end_exclusive)>day(line.period_end))
      return 'Verify the service dates of credit '+credit.id+' against its original invoice line.';
    credits.set(line.id,(credits.get(line.id)||0)+integer(credit.amount));
  }
  for(const line of lines){
    const net=integer(line.amount)-integer(line.discount_amount)-(credits.get(line.id)||0);
    if(!net)continue;
    let from=day(line.period_start),to=day(line.period_end);
    if(usageMonth&&from>=usageMonth.start&&to<=usageMonth.end){
      // Monthly usage statements can label the whole month for a partial contract term.
      from=Math.max(from,periods[0].start);to=Math.min(to,periods[0].end);
    }
    const candidates=periods.filter(p=>p.start<=from&&to<=p.end&&from<to);
    const catchup=candidates.find(p=>p.kind==='upgrade'&&p.start===from&&p.end===to&&p.amount===net);
    const period=catchup||candidates.find(p=>p.kind!=='upgrade')||candidates[0];
    if(!period)return 'Verify invoice line '+line.id+' ('+line.period_start.slice(0,10)+' through '+iso(day(line.period_end)-1)+') against the signed billing periods.';
    period.issued+=net;period.spans.push([from,to]);
  }
  for(const period of periods.filter(p=>p.spans.length)){
    let through=period.start,previousStart=null;
    for(const [from,to] of period.spans.sort((a,b)=>a[0]-b[0])){
      if(from>through)break;
      if(from<through&&(from!==previousStart||to!==through))
        return 'Verify overlapping issued service periods at '+iso(from)+' for the signed period '+iso(period.start)+' through '+iso(period.end-1)+'.';
      through=to;previousStart=from;
    }
    if(through<period.end)return 'Verify invoice coverage from '+iso(through)+'. The signed billing period is '+iso(period.start)+' through '+iso(period.end-1)+'.';
  }
  const short=periods.find(p=>p.issued<p.amount),excess=periods.find(p=>p.issued>p.amount);
  if(short&&excess)return 'Verify the charge for '+iso(short.start)+' through '+iso(short.end-1)+'. Excess billing for '+iso(excess.start)+' through '+iso(excess.end-1)+' offsets the shortfall.';
  return '';
}
function activeTerms(docs: ContractDocument[],d: number){
  const current: SourceRow={};for(const doc of docs)if(inside(d,day(doc.effective_from),day(doc.effective_to)))for(const [key,v] of Object.entries(doc.terms))if(v!=='')current[key]=v;
  return current;
}
export function signedTerms(c: ContractContext,bundle: SourceBundle,id: string){
    const {start,end}=c;
    const docs=c.contracts.filter(x=>x.salesforce_account_id===id&&overlaps(day(x.effective_from),day(x.effective_to),start,end)).map(x=>({...x,terms:c.terms.get(x.document_id)||{}})).sort((x,y)=>x.effective_from.localeCompare(y.effective_from)||Number(x.document_type==='amendment')-Number(y.document_type==='amendment'));
    const bases=docs.filter(x=>x.document_type==='order_form'),base=bases[0];
    const valid=base&&bases.length===1&&docs.every(x=>x.terms.pdf_sha256&&x.terms.pdf_sha256===bundle.hashes['contracts/'+x.document_filename])&&docs.filter(x=>x.document_type==='amendment').every(x=>x.contract_id===base.contract_id&&docs.some(p=>p.document_id===x.supersedes_document_id));
    return {docs,bases,base,valid};
}
export function cadenceReview(docs: ContractDocument[],base: ContractDocument,start: number,end: number){
  const change=docs.find(d=>d.document_type==='amendment'&&d.terms.cadence&&d.terms.cadence!==base.terms.cadence&&
    Math.max(start,day(d.effective_from),day(d.terms.invoice_change_from||d.effective_from))<Math.min(end,day(d.effective_to)));
  return change?'Review the platform billing schedule. '+change.document_id+' changes the billing frequency from '+base.terms.cadence+' to '+change.terms.cadence+'.':'';
}
export function platformServiceTerms(base: ContractDocument,amendments: ContractDocument[],start: number,end: number){
  const documents=[base,...amendments.filter(({terms:t})=>t.increment_usd||t.annual_usd||t.invoice_usd||
    t.invoice_change_from||t.catchup_usd||t.final_credit_usd||t.cadence)];
  const datesAgree=(doc: ContractDocument)=>doc.effective_from===doc.terms.effective_from&&doc.effective_to===doc.terms.effective_to;
  const baseVerified=datesAgree(base);
  return documents.map(doc=>{
    const verified=datesAgree(doc),periodVerified=baseVerified&&verified;
    const first=Math.max(start,day(base.effective_from),day(doc.effective_from));
    const endExclusive=Math.min(end,day(base.effective_to),day(doc.effective_to));
    return {documentId:doc.document_id,label:doc===base?'Base subscription':'Signed amendment',
      serviceStart:verified?doc.effective_from:null,lastServiceDay:verified?iso(day(doc.effective_to)-1):null,
      periodVerified,periodStart:periodVerified&&first<endExclusive?iso(first):null,
      periodThrough:periodVerified&&first<endExclusive?iso(endExclusive-1):null};
  });
}
export function platformObligations(docs: ContractDocument[],base: ContractDocument,start: number,end: number): PlatformCharge[]{
  const t=base.terms,first=day(base.effective_from),last=day(base.effective_to);
  const amendments=docs.filter(x=>x.document_type==='amendment');
  if(!['annual','monthly'].includes(t.cadence))return [{kind:'platform',start:iso(Math.max(start,first)),end:iso(Math.min(end,last)),amount:null,
    hold:'Verify the signed platform billing frequency on '+base.document_id+'.'}];
  const months=t.cadence==='annual'?12:1,periods: PlatformCharge[]=[];
  for(let index=0,anchor=first;anchor<Math.min(end,last);){
    const following=Math.min(addMonth(first,++index*months),last);
    if(overlaps(anchor,following,start,end)){
      const feeDoc=amendments.filter(x=>x.terms.invoice_change_from&&day(x.terms.invoice_change_from)<=anchor&&inside(anchor,day(x.effective_from),day(x.effective_to))).at(-1)||base;
      const hold=cadenceReview(amendments,base,Math.max(start,anchor),Math.min(end,following))||
        (String(feeDoc.terms.invoice_usd??'').trim()?'':'Verify the signed recurring platform fee on '+feeDoc.document_id+'.');
      if(hold){
        periods.push({kind:'platform',start:iso(anchor),end:iso(following),amount:null,hold});
        anchor=following;
        continue;
      }
      const recurringFee=cents(feeDoc.terms.invoice_usd);
      const finalCredit=following===last?sum(amendments,x=>cents(x.terms.final_credit_usd||'0')):0;
      periods.push({kind:'platform',start:iso(anchor),end:iso(following),amount:recurringFee-finalCredit,
        recurringFee,documentId:feeDoc.document_id});
    }
    anchor=following;
  }
  for(const am of amendments.filter(x=>x.terms.catchup_usd&&inside(day(x.effective_from),start,end))){
    periods.push({kind:'upgrade',start:am.effective_from,end:iso(Math.min(end,day(am.effective_to))),amount:cents(am.terms.catchup_usd)});
  }
  return periods;
}
export function usageTerms(docs: ContractDocument[],base: ContractDocument,start: number,end: number){
  const serviceDays=each(Math.max(start,day(base.effective_from)),Math.min(end,day(base.effective_to))),weights=new Map<number,number>(),prices=new Set<number>();
  const allowanceTerms: AllowanceTerm[]=[];
  for(const d of serviceDays){
    const active=activeTerms(docs,d),allowed=integer(active.allowance_runs);
    prices.add(rate(active.rate_usd));
    weights.set(allowed,(weights.get(allowed)||0)+1);
    const last=allowanceTerms.at(-1),date=iso(d);
    if(last&&last.runs===allowed){last.days++;last.through=date;}
    else allowanceTerms.push({from:date,through:date,runs:allowed,days:1});
  }
  const allowance=roundRatio(sum([...weights],([value,days])=>value*days),end-start);
  return {weights,allowanceTerms,allowance,price:[...prices][0]??rate(base.terms.rate_usd),multiplePrices:prices.size>1};
}
export function usageInTerm(records: SourceRow[],orders: Pick<ContractRecord, "effective_from" | "effective_to">[]){
  const metered: SourceRow[]=[],outsideUsage: SourceRow[]=[];
  const intervals=orders.map(order=>[day(order.effective_from),day(order.effective_to)]);
  for(const record of records){
    const date=day(record.service_date),covered=intervals.some(([from,to])=>inside(date,from,to));
    if(covered)metered.push(record);
    else outsideUsage.push(record);
  }
  const units=sum(metered,x=>integer(x.units));
  const excluded=sum(outsideUsage,x=>integer(x.units));
  const usageReview=outsideUsage.length?number(excluded)+' mapped runs fall outside the signed order dates. Verify contract coverage before billing those runs.':'';
  return {metered,units,outsideUsage,usageReview};
}
