import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,workspace,read,save,queries,digest} from './tools.mjs';
import {checkReview,explainReview} from '../src/review.mjs';
import {replay} from '../src/reconcile.mjs';
import {explainExports} from '../src/difference.mjs';
import {explainInterruptions} from '../src/interruptions.mjs';
import {sendSnapshot,receiveSnapshot} from './snapshot.mjs';
import {sendComparison,receiveComparison} from './compare.mjs';
import {send,receive} from './transfer.mjs';
import {explainTimeline} from '../src/timeline.mjs';

const {home,cli,search}=workspace();
const folder=process.argv[2]??'evidence';
assert.ok(['evidence','rebuild'].includes(folder));
const source=name=>path.join(root,folder,name);
const manifest=read(source('manifest.json'));
const pack=source('skills.v5');
const bytes=readFileSync(pack);
assert.equal(digest(bytes),manifest.sha256);
assert.equal(manifest.license,'Apache-2.0');
assert.deepEqual(Object.keys(manifest.cards).sort(),Object.keys(queries).sort());
cli('verify',pack);
const config=path.join(home,'receiver.json');
const audit=path.join(home,'audit');
mkdirSync(audit);
cli('mount','add','sha256:'+manifest.sha256,'--path',pack,'--policy',source('policy.json'),
    '--config',config,'--id','skills','--agent','receiver','--audit-dir',audit);
const live=await search(config);
const report=replay(read(path.join(root,'samples/relay.json')));
assert.deepEqual(Object.keys(report.ruleEvidence),Object.keys(queries).sort());

// Use the selected image and its receipts, including when replaying a new build.
const trail=explainTimeline(read(path.join(root,'samples/gap.json')), 'oak', 'T80',
                            name=>readFileSync(source(name)));
assert.deepEqual(trail.windows.map(w=>[w.from,w.status]), [
  [1,'READY'],[2,'PENDING'],[3,'READY'],[4,'READY'],[5,'HOLD']
]);
assert.deepEqual(Object.keys(trail.references),['collision','missing','post','retry']);

const history=explainInterruptions(read(path.join(root,'samples/gap.json')),
                                    name=>readFileSync(source(name)));
assert.deepEqual([history.affected,history.restored,history.open],[1,1,1]);
assert.deepEqual(Object.keys(history.references),['collision','missing','post']);
assert.deepEqual(history.pack,trail.pack);
for (const [id,ref] of Object.entries(history.references)) {
  assert.deepEqual(ref,trail.references[id]);
}
console.log('PASS two interruptions with three rule references');

const relay=read(path.join(root,'samples/relay.json'));
const loader=name=>readFileSync(source(name));
const handoff=explainReview(relay,loader);
assert.deepEqual(handoff.pack,trail.pack);
assert.deepEqual(Object.keys(handoff.references),['collision','currency','missing','overdraw']);
assert.deepEqual(checkReview(relay,handoff,loader),{checked:4,isolated:3,wholeBatch:1});
console.log('PASS three isolated witnesses and one whole-batch review');
for (const [id,card] of Object.entries(manifest.cards)) {
  if (trail.references[id]) {
    assert.equal(trail.references[id].receiptId,card.receiptId);
    assert.equal(trail.references[id].query,queries[id]);
  }
  const file=source(id+'.receipt.json');
  const bundle=read(file);
  const receipt=bundle.receipt;
  assert.equal(digest(readFileSync(file)),card.sha256);
  assert.equal(receipt.receiptId,card.receiptId);
  assert.equal(card.query,queries[id]);
  assert.equal(receipt.query,card.query);
  assert.equal(receipt.hitCount,1);
  assert.equal(receipt.match,'all');
  const [hit]=live[id].hits;
  assert.equal(hit.objectId,receipt.queryResult.hits[0].objectId);
  assert.equal(hit.stateRoot,manifest.stateRoot);
  assert.equal(hit.resultRoot,receipt.queryResult.resultRoot);
  const text=readFileSync(path.join(root,'skills',id,'SKILL.md'),'utf8').trim();
  assert.ok(hit.excerpt.endsWith(text),'Different source for '+id);
  const verified=JSON.parse(cli('receipt','verify',file,'--pack',pack));
  const cite=JSON.parse(cli('receipt','cite',file,'--pack',pack));
  assert.deepEqual(verified,read(source(id+'.verify.json')));
  assert.deepEqual(cite,read(source(id+'.cite.json')));
  assert.equal(verified.ok,true);
  assert.equal(verified.decision,'allow');
  assert.equal(verified.integrity,'record-and-replay');
  assert.equal(verified.redactedCaller,true);
  assert.equal(cite.bundleSha256,'sha256-'+card.sha256);
  assert.equal(cite.pack.byteSha256,manifest.sha256);
  assert.equal(cite.pack.stateRoot,manifest.stateRoot);
  console.log('PASS',id,card.receiptId,hit.objectId);
}

// A corrected event releases two payments, including one with no row edits.
// The live checks above cover every receipt cited by this local report.
const diff=explainExports(read(path.join(root,'samples/gap.json')),
                          read(path.join(root,'samples/resolved.json')),loader);
assert.deepEqual(diff.pack,trail.pack);
assert.deepEqual(diff.changes.map(c=>[c.payment,c.removed,c.added,c.after.net]),[
  ['T80',[],[],'900'],['T91',[5],[1],'60']
]);
assert.deepEqual(diff.totalChanges,[{merchant:'oak',currency:'EUR',delta:'960'}]);
assert.deepEqual(Object.keys(diff.references),['collision','post','retry']);
for (const [rule,ref] of Object.entries(diff.references)) {
  assert.deepEqual(ref,{path:'evidence/'+rule+'.receipt.json',...manifest.cards[rule]});
  assert.equal(live[rule].hits[0].objectId,read(source(rule+'.receipt.json')).receipt.queryResult.hits[0].objectId);
}
console.log('PASS two restored payments, three live rule references, EUR +960 minor units');

// Only this published image and the redacted receipts in its pinned manifest
// are transferable. A locally rebuilt image has its own receipt history.
if (folder==='evidence') {
  const relayProof=await receive(relay,send(relay));
  assert.deepEqual([relayProof.checked,relayProof.isolated,relayProof.wholeBatch],[4,3,1]);
  assert.deepEqual(relayProof.proofs.map(p=>p.rule),Object.keys(handoff.references));
  const sorted=read(path.join(root,'samples/relay-sorted.json'));
  const local=await receiveSnapshot(sorted,sendSnapshot(relay));
  assert.deepEqual(local.proofs,relayProof.proofs);
  assert.deepEqual([local.checked,local.isolated,local.wholeBatch],[4,3,1]);
  assert.deepEqual(local.cases.map(c=>[c.firstSeen,c.rule,c.rows]),[
    [2,'missing',[2]],[4,'overdraw',[6,7,10]],[8,'currency',[8,9]],[14,'collision',[14,15]]
  ]);
  console.log('PASS reordered export with four live proofs and local row numbers');
  const gap=read(path.join(root,'samples/gap.json'));
  const fixed=read(path.join(root,'samples/resolved.json'));
  const packet=sendComparison(gap,fixed);
  const result=await receiveComparison(gap.toReversed(),fixed.toReversed(),packet);
  assert.deepEqual(result.local,explainExports(gap.toReversed(),fixed.toReversed()));
  assert.deepEqual(result.proofs.map(x=>[x.rule,x.cases]),[['collision',2],['post',2],['retry',1]]);
  assert.deepEqual(result.local.changes.map(x=>[x.removed,x.added]),[[[],[]],[[1],[5]]]);
  console.log('PASS offline comparison with three proofs and receiver positions');
  const shared=await receive(gap,send(gap));
  assert.deepEqual(shared.proofs.map(p=>[p.rule,p.cases]),[['collision',2]]);
  console.log('PASS four portable proofs and one shared collision proof for two cases');
}

// Test rejection with disposable copies. Neither changed file is published.
const wrong=read(source('overdraw.receipt.json'));
wrong.receipt.queryResult.hits[0].objectId=live.retry.hits[0].objectId;
const badBundle=path.join(home,'wrong.json');
save(badBundle,wrong);
const badImage=path.join(home,'wrong.v5');
const changed=Buffer.from(bytes);
changed[changed.length-1]^=1;
writeFileSync(badImage,changed);
assert.throws(()=>cli('receipt','verify',badBundle,'--pack',pack));
assert.throws(()=>cli('receipt','verify',source('overdraw.receipt.json'),'--pack',badImage));
console.log('PASS rejected changed result and changed image');
console.log('PASS all six rules used by the sample, retrieved through MCP and replayed');
