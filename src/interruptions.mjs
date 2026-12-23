/** Find losses of READY status across a complete batch, without a payment selector. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseInput,validateCallback} from './reconcile.mjs';
import {timeline} from './timeline.mjs';
import {ruleReferences} from './changes.mjs';

// Project the batch onto each payment. The only cross-payment dependency is
// the first incompatible claimant of a merchant event. That hold is permanent.
// Even rows of a held payment can introduce new events that affect others.
function partition(batch) {
  if (!Array.isArray(batch)) throw new Error('Expected a JSON array of callbacks');
  const groups=new Map(), owner=new Map();
  for (const [i,row] of batch.entries()) {
    validateCallback(row,i);
    // Valid IDs cannot contain a slash.
    const key=row.merchant+'/'+row.payment;
    const event=row.merchant+'/'+row.event;
    if (!groups.has(key)) groups.set(key,{cuts:[],rows:[]});
    const group=groups.get(key);
    if (!group.cross) {
      group.cuts.push(i+1);
      group.rows.push(row);
    }
    const prior=owner.get(event);
    if (!prior) owner.set(event,group);
    else if (prior!==group) {
      prior.cross??=i+1;
      group.cross??=i+1;
    }
  }
  return groups;
}

function review(group,size) {
  const {cuts,rows,cross}=group;
  const {merchant,payment}=rows[0];
  const {windows}=timeline(rows,merchant,payment);
  const episodes=[];
  let ready=false, active=null;
  function observe(cut,status,rules) {
    if (status==='READY') {
      if (active) active.resumedAt=cut;
      ready=true;
      active=null;
    } else if (ready || active) {
      if (ready) {
        active={from:cut,resumedAt:null,states:[]};
        episodes.push(active);
      }
      const last=active.states.at(-1);
      if (!last || last.status!==status || last.rules.join()!==rules.join())
        active.states.push({from:cut,status,rules});
      ready=false;
    }
  }
  for (const w of windows) {
    const cut=cuts[w.from-1];
    if (cross && cut>=cross) break;
    observe(cut,w.status,w.rules);
  }
  if (cross) observe(cross,'HOLD',['collision']);
  if (!episodes.length) return null;
  const unavailable=episodes.reduce((n,e)=>n+(e.resumedAt??(size+1))-e.from,0);
  return {firstSeen:cuts[0],unavailable,episodes};
}

export function interruptions(batch) {
  const groups=partition(batch);
  const findings=[];
  let restored=0,open=0;
  for (const group of groups.values()) {
    const result=review(group,batch.length);
    if (!result) continue;
    findings.push(result);
    for (const e of result.episodes) {
      if (e.resumedAt===null) open++;
      else restored++;
    }
  }
  return {records:batch.length,payments:groups.size,affected:findings.length,restored,open,findings};
}

export function explainInterruptions(batch,load) {
  const report=interruptions(batch);
  const rules=new Set();
  if (report.affected) rules.add('post');
  for (const finding of report.findings)
    for (const episode of finding.episodes)
      for (const state of episode.states)
        for (const rule of state.rules) rules.add(rule);
  return {...report,...ruleReferences(rules,load)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const [file,...rest]=process.argv.slice(2);
    if (!file || rest.length) throw new Error('Usage: node src/interruptions.mjs FILE');
    const batch=parseInput(readFileSync(file==='-'?0:file,'utf8'));
    console.log(JSON.stringify(explainInterruptions(batch),null,2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' :
      error.code ? 'Cannot read batch or local evidence' : error.message);
    process.exitCode=1;
  }
}
