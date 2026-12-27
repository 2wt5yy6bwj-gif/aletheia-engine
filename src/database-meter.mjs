// Extracted from the Aletheia collector. A D1-compatible adapter supplies measured result metadata.
export function collectorBudgetDB(db, limits) {
  let rows=0, statements=0, stopped=false, uncertain=false;
  function before(n=1) {
    if(stopped || rows>=limits.rows || statements+n>limits.statements) {
      stopped=true; throw Error('D1 采集读取预算熔断');
    }
    statements+=n;
  }
  function charge(result) {
    const n=result?.meta?.rows_read;
    if(!Number.isSafeInteger(n)||n<0) {stopped=true;uncertain=true;}
    else { rows+=n; if(rows>=limits.rows)stopped=true; }
    return result;
  }
  // first() has no D1 metadata; all() preserves metadata for the bounded
  // singleton queries used by the collector. No raw prepared calls outside batch.
  async function measured(fn) {
    try{return await fn();}
    catch(e){uncertain=true;if(/\b7500\b|daily row (read|write) limit/i.test(String(e?.message||e)))stopped=true;throw e;}
  }
  function wrap(target){
    return {
      stmt: (...args)=>target.stmt(...args),
      async first(sql,...args){before();return charge(await measured(()=>target.stmt(sql,...args).all())).results[0]??null;},
      async all(sql,...args){before();return charge(await measured(()=>target.stmt(sql,...args).all())).results;},
      async run(sql,...args){before();return charge(await measured(()=>target.run(sql,...args)));},
      async batch(items){before(items.length);const out=await measured(()=>target.batch(items));out.forEach(charge);return out;},
      usage:()=>({rows,statements,stopped,uncertain})
    };
  }
  const result=wrap(db);
  // Both bindings share one per-invocation read/statement meter.
  if(typeof db.budget==='function')result.budget=()=>wrap(db.budget());
  if(typeof db.taskControl==='function')result.taskControl=()=>wrap(db.taskControl());
  if(typeof db.legacyTask==='function')result.legacyTask=()=>wrap(db.legacyTask());
  return result;
}
