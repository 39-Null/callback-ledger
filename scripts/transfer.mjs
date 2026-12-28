/** Agent handoff with a pinned Knolo image and one bundle per decision rule. */
import {mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {digest, queries, root, save, workspace} from './tools.mjs';
import {parseInput} from '../src/reconcile.mjs';
import {review, explainReview, checkReview} from '../src/review.mjs';

// The receiver trusts this release's pin, never a checksum chosen by a sender.
// It covers the image, the state root, and all six redacted bundle digests.
const pin='fdaaadda213c678a2d6fd0bfb38f5f9204e10479c8f67de16f20b54b2be3484e';
const format='callback-review/v1';
const shipped=name=>readFileSync(join(root,'evidence',name));
function requireThat(ok,reason) {
  if (!ok) throw new Error(reason);
}

export function packetFor(kind,report,load=shipped) {
  const bytes=load('manifest.json');
  requireThat(digest(bytes)===pin,'Unexpected manifest');
  const bundles={};
  for (const rule of Object.keys(report.references))
    bundles[rule]=load(rule+'.receipt.json').toString('utf8');
  return {format:kind,manifest:bytes.toString('utf8'),image:load('skills.v5').toString('base64'),
                report,bundles};
}

export function send(batch,load=shipped) {
  const packet=packetFor(format,explainReview(batch,load),load);
  // Also reject a sender whose files changed between the two reads.
  unpack(batch,packet);
  return packet;
}

// Validate the entire envelope before starting a child process. All names are
// derived from the receiver's replay. Sender-supplied paths are never opened.
export function checkPacket(kind,packet,decisions,rules) {
  requireThat(equal(Object.keys(packet).sort(),['bundles','format','image','manifest','report']) &&
              packet.format===kind,'Unknown handoff');
  requireThat(typeof packet.manifest==='string' && digest(packet.manifest)===pin,'Unexpected manifest');
  const manifest=JSON.parse(packet.manifest);
  requireThat(typeof packet.image==='string','Invalid image');
  const image=Buffer.from(packet.image,'base64');
  requireThat(digest(image)===manifest.sha256 && image.toString('base64')===packet.image,'Invalid image');
  requireThat(packet.bundles && !Array.isArray(packet.bundles) && typeof packet.bundles==='object' &&
              equal(Object.keys(packet.bundles).sort(),rules),'Wrong rule set');
  const references={},files=new Map([['manifest.json',packet.manifest],['skills.v5',image]]);
  for (const rule of rules) {
    const card=manifest.cards[rule], bytes=packet.bundles[rule];
    requireThat(Object.hasOwn(queries,rule) && queries[rule]===card.query &&
                typeof bytes==='string' && digest(bytes)===card.sha256,'Wrong receipt');
    const name=rule+'.receipt.json';
    files.set(name,bytes);
    references[rule]={path:'evidence/'+name,...card};
  }
  const pack={sha256:manifest.sha256,stateRoot:manifest.stateRoot};
  requireThat(equal(packet.report,{...decisions,pack,references}),'Different decisions or references');
  return {rules,files,pack};
}

export function unpack(batch,packet) {
  const decisions=review(batch);
  const rules=[...new Set(decisions.cases.map(c=>c.rule))].sort();
  return checkPacket(format,packet,decisions,rules);
}

// Call only with the result of checkPacket and locally derived case counts.
export async function replayEvidence({rules,files,pack},counts) {
  const {home,cli,search}=workspace();
  try {
    const image=join(home,'skills.v5');
    writeFileSync(image,files.get('skills.v5'));
    cli('verify',image);
    const proofs=[];
    if (rules.length) {
      const audit=join(home,'audit'),config=join(home,'receiver.json'),policy=join(home,'policy.json');
      mkdirSync(audit);
      save(policy,JSON.parse(files.get(rules[0]+'.receipt.json')).policy);
      cli('mount','add','sha256:'+pack.sha256,'--path',image,'--policy',policy,
          '--config',config,'--id','skills','--agent','receiver','--audit-dir',audit);
      const live=await search(config,rules);
      for (const rule of rules) {
        const name=rule+'.receipt.json',file=join(home,name);
        const raw=files.get(name), {receipt}=JSON.parse(raw);
        writeFileSync(file,raw);
        const proof=JSON.parse(cli('receipt','verify',file,'--pack',image));
        const cite=JSON.parse(cli('receipt','cite',file,'--pack',image));
        const hits=live[rule].hits;
        requireThat(proof.ok===true && proof.integrity==='record-and-replay' &&
          proof.decision==='allow' && proof.redactedCaller===true &&
          proof.receiptId===receipt.receiptId && proof.stateRoot===pack.stateRoot &&
          proof.byteSha256===pack.sha256 && hits.length===1 &&
          hits[0].objectId===receipt.queryResult.hits[0].objectId &&
          hits[0].resultRoot===receipt.queryResult.resultRoot &&
          hits[0].stateRoot===pack.stateRoot,'Rule replay diverged');
        // The caller checks this fresh citation against the manifest.
        files.set(rule+'.cite.json',JSON.stringify(cite));
        proofs.push({rule,cases:counts.get(rule),receiptId:receipt.receiptId,
                     objectId:hits[0].objectId,bundleSha256:cite.bundleSha256});
      }
    }
    return proofs;
  } finally {
    // Only the new job directory created by workspace(), never caller paths.
    const job=realpathSync(home);
    if (dirname(job)===realpathSync(join(root,'.tmp')) && /^job-[A-Za-z0-9]{6}$/.test(basename(job)))
      rmSync(job,{recursive:true,force:true,maxRetries:3});
  }
}

export async function receive(batch,packet) {
  const evidence=unpack(batch,packet);
  const counts=new Map();
  for (const c of packet.report.cases) counts.set(c.rule,(counts.get(c.rule)??0)+1);
  const proofs=await replayEvidence(evidence,counts);
  const checked=checkReview(batch,packet.report,name=>evidence.files.get(name));
  return {...checked,pack:evidence.pack,proofs};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [mode,file,input,...extra]=process.argv.slice(2);
  const read=name=>parseInput(readFileSync(name==='-'?0:name,'utf8').replace(/^\uFEFF/,''));
  if (!file || extra.length || !(mode==='send' && !input ||
      mode==='receive' && input && !(file==='-' && input==='-'))) {
    console.error('Usage: node scripts/transfer.mjs send BATCH | receive BATCH PACKET');
    process.exitCode=1;
  } else try {
    const batch=read(file);
    const output=mode==='send'?send(batch):await receive(batch,read(input));
    console.log(JSON.stringify(output,null,2));
  } catch {
    console.error('Handoff failed. Check the local batch, packet, release pin and installed Knolo tools.');
    process.exitCode=1;
  }
}
