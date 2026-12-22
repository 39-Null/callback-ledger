/** Compare two arrival cuts without exposing the individual callbacks. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {parseInput,replay} from './reconcile.mjs';

const byId=p=>p.merchant+'/'+p.payment;
const summary=p=>p ? {
  status:p.status, currency:p.currency??null, net:p.net,
  rules:[...new Set(p.evidence.map(x=>x.rule))].sort()
} : null;
const amount=p=>p?.status==='READY'?BigInt(p.net):0n;

// Both snapshots come from the same ordered batch. A late callback can
// invalidate an earlier payment through a shared merchant event ID.
export function compareCuts(batch,from,to) {
  if (!Array.isArray(batch) || ![from,to].every(Number.isSafeInteger) ||
      from<0 || from>to || to>batch.length) throw new Error('Invalid arrival cuts');
  const after=replay(batch.slice(0,to));
  const before=replay(batch.slice(0,from));
  const prior=new Map(before.payments.map(p=>[byId(p),p]));
  const changes=[];
  const deltas=new Map();
  function account(p,sign) {
    if (p?.status!=='READY') return;
    const k=p.merchant+'/'+p.currency;
    deltas.set(k,(deltas.get(k)??0n)+sign*amount(p));
  }
  for (const current of after.payments) {
    const previous=prior.get(byId(current));
    const a=summary(previous), b=summary(current);
    if (equal(a,b)) continue;
    changes.push({merchant:current.merchant,payment:current.payment,before:a,after:b});
    account(previous,-1n);
    account(current,1n);
  }
  const totalChanges=[...deltas.keys()].sort().filter(k=>deltas.get(k)!==0n).map(k=>{
    const [merchant,currency]=k.split('/');
    return {merchant,currency,delta:String(deltas.get(k))};
  });
  return {from,to,changes,totalChanges};
}

// Only fixed rule names select files. No merchant or payment data enters
// the receipt lookup. Full MCP replay remains the job of npm run verify.
const directory=new URL('../evidence/',import.meta.url);
const read=name=>readFileSync(new URL(name,directory));
export function ruleReferences(names,load=read) {
  const manifest=JSON.parse(load('manifest.json'));
  const dig=buf=>createHash('sha256').update(buf).digest('hex');
  if (dig(load('skills.v5'))!==manifest.sha256) throw new Error('Pack digest mismatch');
  const rules=new Set(names);
  const references={};
  for (const rule of [...rules].sort()) {
    if (!['missing','currency','post','retry','collision','overdraw'].includes(rule))
      throw new Error('Unknown rule');
    const card=manifest.cards[rule];
    const path=rule+'.receipt.json';
    const bytes=load(path);
    const bundle=JSON.parse(bytes);
    const cite=JSON.parse(load(rule+'.cite.json'));
    if (dig(bytes)!==card.sha256 || cite.bundleSha256!=='sha256-'+card.sha256 ||
        bundle.receipt.query!==card.query || bundle.receipt.receiptId!==card.receiptId ||
        ![cite,bundle].every(x=>x.pack.byteSha256===manifest.sha256 && x.pack.stateRoot===manifest.stateRoot))
      throw new Error('Evidence mismatch for '+rule);
    references[rule]={path:'evidence/'+path,query:card.query,receiptId:card.receiptId,
                      sha256:card.sha256};
  }
  return {pack:{sha256:manifest.sha256,stateRoot:manifest.stateRoot},references};
}

export function withReceipts(report,load=read) {
  const names=report.changes.flatMap(c=>[...(c.before?.rules??[]),...c.after.rules]);
  return {...report,...ruleReferences(names,load)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [, ,file,first,last,...extra]=process.argv;
    if (!file || extra.length || ![first,last].every(n=>/^(0|[1-9][0-9]*)$/.test(n)))
      throw new Error('Usage: node src/changes.mjs FILE FROM TO');
    const events=parseInput(readFileSync(file==='-'?0:file,'utf8'));
    const report=compareCuts(events,Number(first),Number(last));
    console.log(JSON.stringify(withReceipts(report),null,2));
  } catch(err) {
    console.error(err instanceof SyntaxError ? 'Invalid JSON' : err.message);
    process.exitCode=1;
  }
}
