'use strict';
(() => {
  const R=globalThis.Replay;
  function sourceRecommendations(controls,month){
    return controls.filter(c=>c.status==='Hold').map(c=>({
      customer:'Period close',period:month,owner:'Finance Systems',group:'Billing and close',finding:c.name,
      evidence:c.source+' · Expected '+c.expected+', observed '+c.observed+'.',
      next:'Reconcile the source records and import the corrected files in Settings.',
      links:[{route:'#settings?period='+encodeURIComponent(month),label:'Source imports'}]
    }));
  }
  function recommendations(report){
    const {month,rows,entries,workspaceCases,followups}=report;
    const link=(route,label)=>({route:route+'?period='+encodeURIComponent(month),label});
    if(report.globalHold)return sourceRecommendations(report.controls,month);

    const list=[];
    const chargeLink=(r,label)=>link('#close/customer/'+encodeURIComponent(r.id)+'/evidence',label);
    const candidates=rows.filter(r=>r.attributionHold);
    for(const r of rows){
      // The customer calculation is conditional. With a single unowned workspace, cite it on that investigation.
      if(r.attributionHold&&workspaceCases.length===1)continue;
      const reclass=entries.filter(e=>e.finding===r.id&&e.debit[0]!=='4'&&e.credit[0]!=='4');
      const duplicate=r.notes.find(n=>n.startsWith('Repeated meter record'));
      if(!r.diff&&!r.rev&&!r.held&&!r.usageReview&&!duplicate&&!reclass.length)continue;

      const docs=r.refs.find(ref=>ref.table==='contract_register')?.ids||[];
      const invoices=r.refs.find(ref=>ref.table==='stripe_invoices')?.ids||[];
      const references=[docs.at(-1),invoices[0]].filter(Boolean).join(' · ')||'Source records';
      const price=r.notes.find(n=>n.startsWith('Invoice unit price'));
      const late=r.notes.find(n=>n.includes('arrived after invoice finalization'));
      const amendment=r.notes.find(n=>n.includes('billing-system load'));
      const missing=r.type==='Usage'&&!invoices.length&&r.diff>0;
      let finding,evidence,next=r.action;
      if(r.held){
        finding=r.type+' requires review';
        evidence=r.notes.find(n=>n.startsWith('Ownership is unverified.'))||r.action;
        if(evidence===next)evidence='Issued '+R.usd(r.actual)+' for this charge. Review the signed terms and service dates.';
      }else if(r.diff){
        finding=r.type+' '+(r.diff>0?'underbilled':'overbilled')+' by '+R.usd(Math.abs(r.diff));
        evidence=R.usd(r.expected)+' expected; '+R.usd(r.actual)+' issued, net of credits.';
        const usageBasis=amendment&&r.type==='Usage'&&r.math.find(([label])=>label==='Expected usage charge');
        if(usageBasis){
          evidence='The signed allowance is '+r.allowance.toLocaleString('en-US')+' runs for this month. '+usageBasis[1]+'. Issued '+R.usd(r.actual)+'.';
        }else{
          const reason=price||late||amendment||(missing?'No finalized usage line covers this service month.':'');
          if(reason)evidence+=' '+reason;
        }
        if(price)next+=' Correct the unit rate before the next bill.';
        else if(late)next+=' Check for late usage after the next invoice cutoff.';
        else if(amendment)next+=' Confirm the signed change appears on the next bill.';
        else if(missing)next+=' Include the active contract in the next billing run.';
      }else if(r.rev||reclass.length){
        finding=r.rev?r.type+' revenue adjustment of '+R.usd(r.rev):r.type+' balance reclassification';
        evidence=R.usd(r.earned)+' earned; '+R.usd(r.posted)+' posted.';
      }else if(r.usageReview){
        finding='Usage outside the signed service dates';
        evidence=r.usageReview;
        next='Review the dated meter records against the signed service period before billing.';
      }else{
        finding='Duplicate usage record';
        evidence=duplicate;
      }
      if(duplicate){
        if(!evidence.includes(duplicate))evidence+=' '+duplicate;
        next+=' Deduplicate incoming meter records by record ID.';
      }
      for(const e of reclass)next+=' Reclassify '+R.usd(e.amount)+' (debit '+e.debit+', credit '+e.credit+').';
      const meterOnly=(duplicate||r.usageReview)&&!r.diff&&!r.rev&&!r.held&&!reclass.length;
      list.push({customer:r.name,period:month,finding,evidence,next,owner:meterOnly?'Product Operations':r.owner,
        group:meterOnly||r.attributionHold?'Usage':'Billing and close',links:[chargeLink(r,references)]});
    }
    for(const w of workspaceCases){
      const links=[link('#usage/workspace/'+encodeURIComponent(w.id),w.id+' · meter records')];
      const facts=[w.ids.length+' meter records have no verified customer mapping.'];
      if(workspaceCases.length===1){
        for(const r of candidates){
          const exposure=r.conditionalUsage;
          if(exposure?.runs){
            const runs=exposure.runs===w.units?'all these runs':exposure.runs.toLocaleString('en-US')+' runs in its contract term';
            facts.push('If '+r.name+' owns '+runs+', its additional charge would be '+R.usd(exposure.amount)+'.');
          }
          links.push(chargeLink(r,r.name+' · conditional calculation'));
        }
      }
      list.push({customer:'Unassigned workspace',workspaceId:w.id,period:month,owner:'Product Operations',group:'Usage',finding:w.units.toLocaleString('en-US')+' runs without a verified owner',
        evidence:facts.join(' '),next:'Hold these runs out of billing and revenue. Product Operations should confirm the customer and ownership dates, then record the mapping at provisioning.',links});
    }
    for(const f of followups){
      list.push({customer:f.name,period:f.period,followupDocument:f.document,owner:'Billing Operations',group:'Billing and close',finding:'Later-service platform '+(f.amount>0?'shortfall':'overbilling')+' of '+R.usd(Math.abs(f.amount)),
        evidence:R.usd(f.expected)+' under '+f.document+' · '+R.usd(f.issued)+' issued on '+f.invoices.join(', '),next:f.note,
        links:[link('#contracts/'+encodeURIComponent(f.document),'Signed amendment')]});
    }
    return list;
  }
  function recommendationCSV(report){
    return [['Finding','Evidence','Next step'],...recommendations(report).map(r=>[
      [r.customer,r.period,r.finding].join(' · '),[r.evidence,...r.links.map(l=>l.label)].join(' '),r.next])];
  }
  Object.assign(R,{sourceRecommendations,recommendations,recommendationCSV});
})();
