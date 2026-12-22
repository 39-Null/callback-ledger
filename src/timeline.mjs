/** Stream a decision timeline for one payment. Positions count all deliveries. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseInput, validateCallback} from './reconcile.mjs';
import {ruleReferences} from './changes.mjs';

// Each window covers inclusive prefix lengths. We suppress changes to amounts
// and individual IDs. Only a decision or the set of rules can start a window.
export function timeline(batch, merchant, payment) {
  if (!Array.isArray(batch)) throw new Error('Expected a JSON array of callbacks');
  if (![merchant,payment].every(v=>typeof v==='string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v)))
    throw new Error('Expected merchant/payment');
  const ownEvents=new Map(), foreignEvents=new Set(), operations=new Map();
  const captures=new Map(), refunds=new Map(), missing=new Set(), units=new Set();
  const windows=[];
  let collision=false, retry=false, overdraw=false;

  function record(cut) {
    const flags=[];
    let status;
    if (collision) {
      flags.push('collision');
      status='HOLD';
    } else {
      if (units.size>1) flags.push('currency');
      if (missing.size) flags.push('missing');
      if (units.size===1 && overdraw) flags.push('overdraw');
      status=units.size>1 || overdraw ? 'HOLD' : missing.size ? 'PENDING' : 'READY';
      if (status==='READY') flags.push('post');
      if (retry) flags.push('retry');
    }
    const prev=windows.at(-1);
    if (prev && prev.status===status && prev.rules.join(',')===flags.join(',')) return;
    if (prev) prev.through=cut-1;
    windows.push({from:cut,through:batch.length,status,rules:flags});
  }

  for (const [i,e] of batch.entries()) {
    validateCallback(e,i);
    // A collision cannot be undone by appending records. Still validate the
    // entire input so an invalid tail never yields a partial report.
    if (e.merchant!==merchant || collision) continue;
    if (e.payment!==payment) {
      foreignEvents.add(e.event);
      if (ownEvents.has(e.event)) {
        collision=true;
        record(i+1);
      }
      continue;
    }
    const detail=JSON.stringify([e.kind,e.currency,e.amount,e.parent??null]);
    const claim=JSON.stringify([e.operation,detail]);
    if (foreignEvents.has(e.event) ||
        (ownEvents.has(e.event) && ownEvents.get(e.event)!==claim) ||
        (operations.has(e.operation) && operations.get(e.operation)!==detail)) {
      collision=true;
      record(i+1);
      continue;
    }
    // A retry may carry an event ID that a different payment will reuse later.
    ownEvents.set(e.event,claim);
    if (operations.has(e.operation)) {
      retry=true;
      record(i+1);
      continue;
    }
    operations.set(e.operation,detail);
    units.add(e.currency);
    const parent=e.kind==='refund'?e.parent:e.operation;
    if (e.kind==='capture') captures.set(parent,BigInt(e.amount));
    else refunds.set(parent,(refunds.get(parent)??0n)+BigInt(e.amount));
    if (captures.has(parent)) {
      missing.delete(parent);
      if ((refunds.get(parent)??0n)>captures.get(parent)) overdraw=true;
    } else missing.add(parent);
    record(i+1);
  }
  if (!windows.length) throw new Error('Payment not found');
  return {records:batch.length,windows};
}

export function explainTimeline(batch,merchant,payment,load) {
  const result=timeline(batch,merchant,payment);
  const links=ruleReferences(result.windows.flatMap(w=>w.rules),load);
  return {...result,...links};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [file,key,...extra]=process.argv.slice(2);
    if (!file || extra.length || key?.split('/').length!==2)
      throw new Error('Usage: node src/timeline.mjs FILE merchant/payment');
    const raw=readFileSync(file==='-'?0:file,'utf8');
    const batch=parseInput(raw);
    console.log(JSON.stringify(explainTimeline(batch,...key.split('/')),null,2));
  } catch(err) {
    console.error(err instanceof SyntaxError?'Invalid JSON':err.message);
    process.exitCode=1;
  }
}
