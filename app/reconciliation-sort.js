'use strict';
(() => {
  const collator=new Intl.Collator('en',{numeric:true,sensitivity:'base'});

  // Expanded evidence travels with its charge, even when the header reorders the table.
  Replay.bindReconciliationSort=(table,keys,state,mobileSelect)=>{
    const headers=Array.from(table.tHead.rows[0].cells);
    const body=table.tBodies[0],groups=[];
    for(const row of body.rows){
      if(row.cells[0].colSpan>1)groups[groups.length-1].push(row);
      else groups.push([row]);
    }

    function apply(){
      const index=keys.indexOf(state.key);
      const sorted=groups.slice();
      if(index>=0){
        const bySize=state.key==='diff'||state.key==='rev';
        function value(row){
          const cell=row.cells[index];
          if(!cell.hasAttribute('data-cents'))return cell.textContent.trim();
          if(cell.dataset.cents==='')return null;
          return bySize?Math.abs(Number(cell.dataset.cents)):Number(cell.dataset.cents);
        }
        const values=new Map(groups.map(group=>[group,value(group[0])]));
        sorted.sort((a,b)=>{
          const x=values.get(a),y=values.get(b);
          if(x==null||y==null)return Number(x==null)-Number(y==null);
          const comparison=typeof x==='number'?x-y:collator.compare(x,y);
          return state.descending?-comparison:comparison;
        });
      }
      const fragment=document.createDocumentFragment();
      for(const group of sorted)fragment.append(...group);
      body.append(fragment);
      headers.forEach((header,i)=>{
        if(i===index)header.setAttribute('aria-sort',state.descending?'descending':'ascending');
        else header.removeAttribute('aria-sort');
      });
      if(mobileSelect)mobileSelect.value=index<0?'':state.key+(state.descending?':desc':':asc');
    }

    headers.forEach((header,index)=>{
      const key=keys[index],label=header.textContent;
      if(!key)return;
      const numeric=key!=='name'&&key!=='type'&&key!=='status';
      const bySize=key==='diff'||key==='rev';
      const button=document.createElement('button');
      button.type='button';button.dataset.sort=key;button.textContent=label;
      button.setAttribute('aria-label',bySize?label+' by absolute amount':label);
      if(bySize)button.title='Sort by absolute dollar amount';
      button.onclick=()=>{
        state.descending=state.key===key?!state.descending:numeric;
        state.key=key;
        apply();
      };
      header.replaceChildren(button);
      if(mobileSelect){
        header.setAttribute('aria-label',label);
        for(const descending of [numeric,!numeric]){
          const direction=bySize?(descending?'largest first':'smallest first'):numeric?(descending?'highest first':'lowest first'):(descending?'Z to A':'A to Z');
          mobileSelect.add(new Option(label+', '+direction,key+(descending?':desc':':asc')));
        }
      }
    });
    if(mobileSelect)mobileSelect.onchange=()=>{
      const [key,direction]=mobileSelect.value.split(':');
      state.key=key;state.descending=direction==='desc';
      apply();
    };
    if(keys.includes(state.key))apply();
  };
})();
