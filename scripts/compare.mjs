/** Reproduce a two-export comparison offline. Only print local details on receipt. */
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {parseInput} from '../src/reconcile.mjs';
import {compareExports} from '../src/difference.mjs';
import {ruleReferences} from '../src/changes.mjs';
import {snapshotDigest} from './snapshot.mjs';
import {packetFor,checkPacket,replayEvidence} from './transfer.mjs';

const format='callback-comparison/v1';

function evaluate(before,after) {
  const local=compareExports(before,after);
  const counts=new Map();
  for (const c of local.changes) {
    // Count each payment once per rule, even if the rule applied on both sides.
    const both=new Set([...(c.before?.rules??[]),...(c.after?.rules??[])]);
    for (const rule of both) counts.set(rule,(counts.get(rule)??0)+1);
  }
  const rules=[...counts.keys()].sort();
  const report={
    beforeSha256:snapshotDigest(before),afterSha256:snapshotDigest(after),
    affected:local.changes.length,
    byRule:Object.fromEntries(rules.map(rule=>[rule,counts.get(rule)]))
  };
  return {local,report,counts,rules};
}

export function sendComparison(before,after,load) {
  const {report,rules}=evaluate(before,after);
  const packet=packetFor(format,{...report,...ruleReferences(rules,load)},load);
  checkPacket(format,packet,report,rules);
  return packet;
}

// Recompute both snapshots, all affected payments and the exact proof set.
// This step is synchronous and does not run Knolo.
export function inspectComparison(before,after,packet) {
  const {local,report,counts,rules}=evaluate(before,after);
  return {local,counts,evidence:checkPacket(format,packet,report,rules)};
}

export async function receiveComparison(before,after,packet) {
  const {local,counts,evidence}=inspectComparison(before,after,packet);
  const expected=structuredClone(packet.report.references);
  const proofs=await replayEvidence(evidence,counts);
  const refs=ruleReferences(evidence.rules,name=>evidence.files.get(name));
  if (!equal(refs.references,expected)) throw new Error('Rule references differ');
  return {local:{...local,...refs},proofs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,...paths]=process.argv.slice(2);
  if (paths.length!==(mode==='send'?2:mode==='receive'?3:-1) ||
      paths.some(p=>!p) || paths.filter(p=>p==='-').length>1) {
    console.error('Usage: node scripts/compare.mjs send BEFORE AFTER | receive BEFORE AFTER PACKET');
    process.exitCode=1;
  } else try {
    const args=paths.map(p=>parseInput(readFileSync(p==='-'?0:p,'utf8').replace(/^\uFEFF/,'')));
    const output=mode==='send'?sendComparison(...args):await receiveComparison(...args);
    console.log(JSON.stringify(output,null,2));
  } catch {
    console.error('Comparison failed. Check both exports, their direction, the packet and Knolo installation.');
    process.exitCode=1;
  }
}
