/**
 * Reconcile one complete snapshot of synthetic, already authenticated callbacks.
 * Event IDs live inside a merchant. Operations live inside a payment.
 */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function parseInput(raw) {
  // Inspect the original numeric token before JS silently rounds tiny fractions.
  const parsed=JSON.parse(raw,(name,value,context)=>{
    if (name==='amount' && !/^[1-9][0-9]*$/.test(context?.source??''))
      throw new Error('Expected a positive integer amount in minor units');
    return value;
  });
  // JSON.parse keeps the last occurrence of an object field. A single callback
  // cannot legitimately state two amounts or two identities. After validating
  // the syntax, scan complete strings and object boundaries, taking escaped
  // spellings into account. A colon identifies a key, never a string value.
  const scopes=[];
  for (const m of raw.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (m[0]==='{') scopes.push(new Set());
    else if (m[0]==='}') scopes.pop();
    else if (m[1]) {
      const name=JSON.parse(m[0].slice(0,-m[1].length));
      const fields=scopes.at(-1);
      if (fields.has(name)) throw new Error('Duplicate field in callback');
      fields.add(name);
    }
  }
  return parsed;
}

const key = (...fields) => JSON.stringify(fields);
const cmp = (x,y) => x < y ? -1 : x > y ? 1 : 0;
const byKey = (a,b) => cmp(a[0],b[0]);
const entries = map => [...map].sort(byKey);

function bucket(map,k,factory) {
  if (!map.has(k)) map.set(k,factory());
  return map.get(k);
}

export {validate as validateCallback};

function validate(e,i) {
  const fail = label => { throw new Error('Record '+(i+1)+' has invalid '+label); };
  if (!e || typeof e!=='object' || Array.isArray(e)) fail('shape');
  if (!['capture','refund'].includes(e.kind)) fail('kind');
  const ids=['merchant','payment','event','operation'];
  if (e.kind==='refund') ids.push('parent');
  if (![...ids,'kind','amount','currency'].every(k=>Object.hasOwn(e,k))) fail('fields');
  for (const field of ids) {
    if (typeof e[field]!=='string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(e[field])) fail(field);
  }
  if (Object.keys(e).length!==ids.length+3) fail('fields');
  if (!Number.isSafeInteger(e.amount) || e.amount<1) fail('amount');
  if (typeof e.currency!=='string' || !/^[A-Z]{3}$/.test(e.currency)) fail('currency');
}

export function replay(events) {
  if (!Array.isArray(events)) throw new Error('Expected a JSON array of callbacks');
  const ledger=new Map(), byEvent=new Map();
  const add=(map,id,value) => bucket(map,id,()=>new Set()).add(value);
  for (const [index,e] of events.entries()) {
    validate(e,index);
    const paymentKey=key(e.merchant,e.payment);
    const tx=bucket(ledger,paymentKey,()=>({
      merchant:e.merchant,payment:e.payment,operations:new Map(),evidence:[],count:0
    }));
    tx.count++;
    const payload=key(e.kind,e.amount,e.currency,e.parent??null);
    const economic=bucket(tx.operations,e.operation,()=>new Map());
    add(economic,payload,e.event);
    const event=bucket(byEvent,key(e.merchant,e.event),()=>new Map());
    event.set(key(e.payment,e.operation,payload),paymentKey);
  }
  // A cross-payment event collision must taint every claimant, even if it
  // appeared far earlier in the input. No arrival order can resolve it.
  for (const [ek,claims] of entries(byEvent)) {
    if (claims.size===1) continue;
    const evidence=entries(claims).map(([claim])=>{
      const [payment,operation,payload]=JSON.parse(claim);
      return {payment,operation,payload:JSON.parse(payload)};
    });
    for (const k of new Set(claims.values())) {
      ledger.get(k).evidence.push({rule:'collision',event:JSON.parse(ek)[1],claims:evidence});
    }
  }

  const totals=new Map(), payments=[];
  for (const [,tx] of entries(ledger)) {
    const {merchant,payment,evidence}=tx;
    const ops=[],units=new Set();
    for (const [operation,variants] of entries(tx.operations)) {
      if (variants.size>1) {
        evidence.push({rule:'collision',operation,claims:entries(variants)
          .map(([p,eventIds])=>({payload:JSON.parse(p),events:[...eventIds].sort()}))});
        continue;
      }
      const [[payload,ids]]=variants;
      const [kind,amount,currency,parent]=JSON.parse(payload);
      ops.push({operation,kind,amount,currency,parent,events:[...ids].sort()});
      units.add(currency);
    }
    if (evidence.length) {
      payments.push({merchant,payment,status:'HOLD',net:null,evidence});
      continue;
    }
    const suppressed=tx.count-ops.length;
    if (suppressed) evidence.push({rule:'retry',suppressed});
    if (units.size>1) evidence.push({rule:'currency',observed:[...units].sort()});
    const charges=new Map(), reversals=new Map();
    let net=0n;
    for (const op of ops) {
      if (op.kind==='capture') {
        charges.set(op.operation,op);
        net+=BigInt(op.amount);
      } else {
        bucket(reversals,op.parent,()=>[]).push(op);
        net-=BigInt(op.amount);
      }
    }
    for (const [parent,list] of entries(reversals)) {
      const capture=charges.get(parent);
      if (!capture) {
        evidence.push({rule:'missing',parent,refunds:list.map(r=>r.operation)});
        continue;
      }
      if (units.size!==1) continue;
      const cap=BigInt(capture.amount);
      let sum=0n;
      const witness=[];
      // A prefix in descending amount order maximizes the sum at fixed size.
      list.sort((x,y)=>y.amount-x.amount || cmp(x.operation,y.operation));
      for (const refund of list) {
        if (sum<=cap) witness.push(refund.operation);
        sum+=BigInt(refund.amount);
      }
      if (sum>cap) evidence.push({rule:'overdraw',parent,cap:String(cap),
                                  refunded:String(sum),excess:String(sum-cap),witness});
    }
    const flags = new Set(evidence.map(e=>e.rule));
    const held = flags.has('currency') || flags.has('overdraw');
    const status = held ? 'HOLD' : flags.has('missing') ? 'PENDING' : 'READY';
    const currency=units.size===1 ? [...units][0] : null;
    if (status==='READY') {
      evidence.push({rule:'post'});
      const k=key(merchant,currency);
      totals.set(k,(totals.get(k)??0n)+net);
    }
    payments.push({merchant,payment,status,currency,net:status==='READY'?String(net):null,
                   operations:ops,evidence});
  }
  const rules=[...new Set(payments.flatMap(p=>p.evidence.map(x=>x.rule)))].sort();
  return {
    records:events.length,
    totals:entries(totals).map(([k,n])=>{const [merchant,currency]=JSON.parse(k);
      return {merchant,currency,net:String(n)};}),
    payments,
    ruleEvidence:Object.fromEntries(rules.map(rule=>[rule,'evidence/'+rule+'.cite.json']))
  };
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [, ,file,option,amount,...rest]=process.argv;
    if (!file || rest.length || (option && (option!=='--cut' || !/^\d+$/.test(amount??''))))
      throw new Error('Usage: node src/reconcile.mjs samples/relay.json [--cut N]');
    const data=parseInput(readFileSync(file==='-' ? 0 : file,'utf8'));
    if (!Array.isArray(data)) throw new Error('Expected a JSON array');
    if (option && Number(amount)>data.length) throw new Error('Cut exceeds input length');
    console.log(JSON.stringify(replay(option?data.slice(0,Number(amount)):data),null,2));
  } catch(err) {
    console.error(err instanceof SyntaxError ? 'Invalid JSON' : err.message);
    process.exitCode=1;
  }
}
