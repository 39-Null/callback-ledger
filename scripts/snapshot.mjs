/** Match complete callback multisets, then translate decision rows for this export. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {parseInput,validateCallback} from '../src/reconcile.mjs';
import {digest} from './tools.mjs';
import {send,unpack,receive} from './transfer.mjs';

const format='callback-snapshot/v1';
const payment=e=>e.merchant+'/'+e.payment;

function index(batch) {
  if (!Array.isArray(batch)) throw new Error('Expected an array');
  const rows=[], first=new Map();
  for (let i=0;i<batch.length;i++) {
    if (!Object.hasOwn(batch,i)) throw new Error('Missing row');
    const e=batch[i];
    validateCallback(e,i);
    const id=payment(e);
    if (!first.has(id)) first.set(id,i+1);
    const tuple=JSON.stringify([e.merchant,e.payment,e.operation,e.kind,
      e.kind==='refund'?e.parent:null,e.currency,e.amount,e.event]);
    rows.push({tuple,local:i+1,id,event:{...e}});
  }
  rows.sort((a,b)=>a.tuple<b.tuple?-1:a.tuple>b.tuple?1:a.local-b.local);
  const batchSha256=digest(format+'\n'+rows.map(r=>r.tuple).join('\n'));
  const canonical=rows.map(r=>r.event);
  function translate(cases) {
    return cases.map(c=>({
      ...c,firstSeen:first.get(rows[c.firstSeen-1].id),
      rows:c.rows.map(n=>rows[n-1].local).sort((a,b)=>a-b)
    })).sort((a,b)=>a.firstSeen-b.firstSeen);
  }
  return {batchSha256,canonical,translate};
}

export function snapshotDigest(batch) {
  return index(batch).batchSha256;
}

export function sendSnapshot(batch,load) {
  const {batchSha256,canonical}=index(batch);
  return {format,batchSha256,packet:send(canonical,load)};
}

function match(batch,envelope) {
  if (!envelope || typeof envelope!=='object' || Array.isArray(envelope) ||
      !equal(Object.keys(envelope).sort(),['batchSha256','format','packet']) ||
      envelope.format!==format) throw new Error('Unknown snapshot format');
  const local=index(batch);
  if (local.batchSha256!==envelope.batchSha256) throw new Error('Different snapshot');
  return local;
}

// Structural and decision checks only. Use receiveSnapshot for live Knolo proofs.
export function inspectSnapshot(batch,envelope) {
  const {canonical,translate}=match(batch,envelope);
  unpack(canonical,envelope.packet);
  return translate(envelope.packet.report.cases);
}

export async function receiveSnapshot(batch,envelope) {
  const {canonical,translate}=match(batch,envelope);
  // Keep stable copies across the asynchronous CLI and MCP checks.
  const packet=structuredClone(envelope.packet);
  const verified=await receive(canonical,packet);
  return {...verified,cases:translate(packet.report.cases)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,file,input,...extra]=process.argv.slice(2);
  const read=name=>parseInput(readFileSync(name==='-'?0:name,'utf8').replace(/^\uFEFF/,''));
  if (!file || extra.length || !(mode==='send' && input===undefined ||
      mode==='receive' && input && !(file==='-' && input==='-'))) {
    console.error('Usage: node scripts/snapshot.mjs send BATCH | receive BATCH ENVELOPE');
    process.exitCode=1;
  } else try {
    const batch=read(file);
    const output=mode==='send'?sendSnapshot(batch):await receiveSnapshot(batch,read(input));
    console.log(JSON.stringify(output,null,2));
  } catch {
    console.error('Snapshot check failed. Check both exports, envelope, release pin and installed Knolo tools.');
    process.exitCode=1;
  }
}
