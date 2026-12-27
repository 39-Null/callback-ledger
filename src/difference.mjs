/** Explain differences between complete, independently ordered exports. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseInput,replay} from './reconcile.mjs';
import {ruleReferences} from './changes.mjs';

// Replay validates the schema, including the ban on "/" in IDs.
const id=e=>e.merchant+'/'+e.payment;
function entry(map,key,make) {
  if (!map.has(key)) map.set(key,make());
  return map.get(key);
}
function index(batch) {
  const report=replay(batch);
  const deliveries=new Map(),claims=new Map();
  for (const [i,e] of batch.entries()) {
    const tuple=JSON.stringify([e.merchant,e.payment,e.event,e.operation,e.kind,
      e.parent??null,e.amount,e.currency]);
    entry(deliveries,tuple,()=>[]).push(i+1);
    const payments=entry(claims,e.merchant+'/'+e.event,()=>new Map());
    if (!payments.has(e.payment)) payments.set(e.payment,i+1);
  }
  return {
    deliveries,claims,
    payments:new Map(report.payments.map(p=>[id(p),p])),
    totals:new Map(report.totals.map(t=>[t.merchant+'/'+t.currency,BigInt(t.net)]))
  };
}

function summary(p) {
  if (!p) return null;
  return {status:p.status,currency:p.currency??null,net:p.net,
          rules:[...new Set(p.evidence.map(e=>e.rule))].sort()};
}

export function compareExports(before,after) {
  const a=index(before), b=index(after);
  const affected=new Map(), shared=[];
  function change(key) {
    return entry(affected,key,()=>{
      const [merchant,payment]=key.split('/');
      return {merchant,payment,removed:[],added:[],sharedEvents:[],
              before:summary(a.payments.get(key)),after:summary(b.payments.get(key))};
    });
  }

  // Pair identical copies in arrival order. Never infer an edit from a
  // common operation ID, which may be precisely the disputed field.
  let matched=0;
  for (const tuple of new Set([...a.deliveries.keys(),...b.deliveries.keys()])) {
    const left=a.deliveries.get(tuple)??[], right=b.deliveries.get(tuple)??[];
    const pairs=Math.min(left.length,right.length);
    matched+=pairs;
    for (let i=pairs;i<left.length;i++)
      change(id(before[left[i]-1])).removed.push(left[i]);
    for (let i=pairs;i<right.length;i++)
      change(id(after[right[i]-1])).added.push(right[i]);
  }

  // An unchanged payment can gain or lose an event collision with a peer.
  // List one representative per claimant, once per event, even for a large
  // fan-out. Intra-payment edits are already covered by row differences.
  const witnesses=m=>[...m.keys()].sort().map(payment=>({payment,row:m.get(payment)}));
  for (const key of [...new Set([...a.claims.keys(),...b.claims.keys()])].sort()) {
    const left=a.claims.get(key)??new Map(), right=b.claims.get(key)??new Map();
    if (left.size<2 && right.size<2) continue;
    if (left.size===right.size && [...left.keys()].every(k=>right.has(k))) continue;
    const [merchant,event]=key.split('/');
    shared.push({merchant,event,before:witnesses(left),after:witnesses(right)});
    for (const peer of new Set([...left.keys(),...right.keys()]))
      change(merchant+'/'+peer).sharedEvents.push(event);
  }

  const changes=[...affected.keys()].sort().map(k=>affected.get(k));
  for (const item of changes) {
    item.removed.sort((x,y)=>x-y);
    item.added.sort((x,y)=>x-y);
  }
  const totalChanges=[];
  for (const key of [...new Set([...a.totals.keys(),...b.totals.keys()])].sort()) {
    const delta=(b.totals.get(key)??0n)-(a.totals.get(key)??0n);
    const [merchant,currency]=key.split('/');
    if (delta!==0n) totalChanges.push({merchant,currency,delta:String(delta)});
  }
  return {beforeRows:before.length,afterRows:after.length,matched,changes,shared,totalChanges};
}

export function explainExports(before,after,load) {
  const report=compareExports(before,after);
  const rules=report.changes.flatMap(c=>[...(c.before?.rules??[]),...(c.after?.rules??[])]);
  return {...report,...ruleReferences(rules,load)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [a,b,...extra]=process.argv.slice(2);
  try {
    if (!a || !b || extra.length || (a==='-' && b==='-'))
      throw new Error('Usage: node src/difference.mjs BEFORE AFTER');
    const read=f=>parseInput(readFileSync(f==='-'?0:f,'utf8').replace(/^\uFEFF/,''));
    console.log(JSON.stringify(explainExports(read(a),read(b)),null,2));
  } catch (err) {
    console.error(err instanceof SyntaxError?'Invalid JSON':err.message);
    process.exitCode=1;
  }
}
