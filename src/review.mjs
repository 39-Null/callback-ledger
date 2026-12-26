/** Local handoff for every unresolved payment, including those never READY. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {parseInput,replay} from './reconcile.mjs';
import {ruleReferences} from './changes.mjs';

// Replay validates each ID and disallows slashes in the components.
const key=e=>e.merchant+'/'+e.payment;

// Keep original row numbers. A merchant event collision can implicate several
// payments, even one whose first delivery occurred long before the other.
function indexRows(batch) {
  const events=new Map(), groups=new Map();
  for (const [i,e] of batch.entries()) {
    const row=i+1, id=key(e);
    if (!groups.has(id)) groups.set(id,{firstSeen:row,operations:new Map()});
    const group=groups.get(id);
    const payload=JSON.stringify([e.kind,e.amount,e.currency,e.parent??null]);
    const event=e.merchant+'/'+e.event;
    const prior=events.get(event);
    if (!prior) events.set(event,{id,row,operation:e.operation,payload});
    else if (prior.id!==id || prior.operation!==e.operation || prior.payload!==payload) {
      const pair=[prior.row,row];
      group.collision??=pair;
      groups.get(prior.id).collision??=pair;
    }
    const first=group.operations.get(e.operation);
    if (!first) group.operations.set(e.operation,{row,payload});
    else if (first.payload!==payload) group.collision??=[first.row,row];
    if (batch[group.firstSeen-1].currency!==e.currency)
      group.currency??=[group.firstSeen,row];
  }
  return groups;
}

// One primary reason per payment. Replay already selects the fewest distinct
// refunds for each overdraw. Add the actual capture and choose the shortest
// such set across parents. A missing capture requires the complete batch.
function locate(payment,group) {
  const position=op=>group.operations.get(op).row;
  if (group.collision) return {rule:'collision',rows:group.collision};
  if (group.currency) return {rule:'currency',rows:group.currency};
  let best,orphan;
  for (const item of payment.evidence) {
    if (item.rule==='overdraw' && (!best || item.witness.length<best.witness.length))
      best=item;
    if (item.rule==='missing') orphan??=item.refunds[0];
  }
  if (best) return {rule:'overdraw',rows:[best.parent,...best.witness].map(position).sort((a,b)=>a-b)};
  if (orphan) return {rule:'missing',rows:[position(orphan)]};
  throw new Error('Unable to locate the unresolved decision');
}

export function review(batch) {
  const {payments}=replay(batch);
  const groups=indexRows(batch), cases=[];
  for (const payment of payments) {
    if (payment.status==='READY') continue;
    const group=groups.get(key(payment));
    const {rule,rows}=locate(payment,group);
    const scope=rule==='missing'?'batch':'rows';
    cases.push({firstSeen:group.firstSeen,status:payment.status,rule,scope,rows});
  }
  cases.sort((a,b)=>a.firstSeen-b.firstSeen);
  return {records:batch.length,payments:payments.length,cases};
}

export function explainReview(batch,load) {
  const report=review(batch);
  return {...report,...ruleReferences(report.cases.map(c=>c.rule),load)};
}

// Rebuild against the receiver's complete snapshot and pack first. Then
// replay each positive witness in isolation. Missing parents have already
// been checked by full replay and cannot be established by a row subset.
export function checkReview(batch,report,load) {
  if (!isDeepStrictEqual(explainReview(batch,load),report))
    throw new Error('Review does not match current decisions, positions or rule receipts');
  let isolated=0;
  for (const item of report.cases) {
    if (item.scope==='batch') continue;
    const target=key(batch[item.firstSeen-1]);
    const {payments}=replay(item.rows.map(n=>batch[n-1]));
    const found=payments.find(p=>key(p)===target);
    if (found?.status!==item.status || !found.evidence.some(e=>e.rule===item.rule))
      throw new Error('Selected rows do not reproduce the named decision');
    isolated++;
  }
  return {checked:report.cases.length,isolated,wholeBatch:report.cases.length-isolated};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2);
    if (args.length!==1 && !(args.length===3 && args[1]==='--check' && args[2]!=='-'))
      throw new Error('Usage: node src/review.mjs FILE [--check REPORT.json]');
    const batch=parseInput(readFileSync(args[0]==='-'?0:args[0],'utf8'));
    const result=args.length===1 ? explainReview(batch) :
      checkReview(batch,parseInput(readFileSync(args[2],'utf8').replace(/^\uFEFF/,'')));
    console.log(JSON.stringify(result,null,2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' :
      error.code ? 'Cannot read input or local evidence' : error.message);
    process.exitCode=1;
  }
}
