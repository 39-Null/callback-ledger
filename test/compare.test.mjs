import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compareExports} from '../src/difference.mjs';
import {sendComparison,inspectComparison} from '../scripts/compare.mjs';
import {send} from '../scripts/transfer.mjs';

const sample=name=>JSON.parse(readFileSync(new URL('../samples/'+name+'.json',import.meta.url)));
const gap=sample('gap'), fixed=sample('resolved'), relay=sample('relay');
const packet=sendComparison(gap,fixed);

test('the unchanged peer needs both collision and restoration evidence',()=>{
  const {local,evidence}=inspectComparison(gap.toReversed(),fixed.toReversed(),packet);
  assert.deepEqual(local.changes.map(c=>[c.payment,c.removed,c.added,c.after.net]),[
    ['T80',[],[],'900'],['T91',[1],[5],'60']
  ]);
  assert.deepEqual(local.shared[0].before.map(w=>w.row),[2,1]);
  assert.deepEqual(evidence.rules,['collision','post','retry']);
  assert.equal(evidence.files.size,5);
  assert.equal(packet.report.affected,2);
  assert.deepEqual(packet.report.byRule,{collision:2,post:2,retry:1});
});

test('both exports can be independently reordered with identical outgoing bytes',()=>{
  const rotate=(a,i)=>a.slice(i).concat(a.slice(0,i));
  for (let i=0;i<gap.length;i++) for (let j=0;j<fixed.length;j++) {
    const a=rotate(gap,i), b=rotate(fixed,j);
    assert.equal(JSON.stringify(sendComparison(a,b)),JSON.stringify(packet));
    assert.deepEqual(inspectComparison(a,b,packet).local,compareExports(a,b));
  }
});

test('an identical multiset needs no receipt even if some cases remain open',()=>{
  for (const batch of [gap,relay,[]]) {
    const p=sendComparison(batch,batch.toReversed());
    assert.equal(p.report.affected,0);
    assert.deepEqual(p.bundles,{});
    assert.deepEqual(inspectComparison(batch,batch,p).local.changes,[]);
  }
});

test('new and removed payments cover all six rules in both directions',()=>{
  for (const [a,b] of [[[],relay],[relay,[]]]) {
    const p=sendComparison(a,b);
    assert.deepEqual(Object.keys(p.bundles),['collision','currency','missing','overdraw','post','retry']);
    assert.equal(p.report.affected,6);
    assert.equal(inspectComparison(a,b,p).local.matched,0);
  }
});

test('a retry of a ready payment uses one post receipt across both sides',()=>{
  const a=[gap[0]], b=[gap[0],gap[0]];
  const p=sendComparison(a,b);
  assert.deepEqual(p.report.byRule,{post:1,retry:1});
  assert.deepEqual(inspectComparison(a,b,p).local.totalChanges,[]);
  assert.throws(()=>inspectComparison(a,[...b,b[0]],p));
});

test('same payment in two merchants stays separate and the packet omits private fields',()=>{
  const entry={...gap[0],merchant:'privateStore',payment:'privateOrder',event:'privateEvent',
               operation:'privateCapture',amount:72143519};
  const a=[entry,{...entry,merchant:'secondStore'}];
  const b=[a[1],{...entry,currency:'USD'}];
  const p=sendComparison(a,b);
  assert.doesNotMatch(JSON.stringify(p),/privateStore|privateOrder|privateEvent|privateCapture|secondStore|72143519/);
  const {local}=inspectComparison(a,b,p);
  assert.deepEqual(local.totalChanges.map(t=>[t.currency,t.delta]),[['EUR','-72143519'],['USD','72143519']]);
  assert.equal(local.changes.length,1);
});

test('direction, coverage and report contents are checked before replay',()=>{
  assert.throws(()=>inspectComparison(fixed,gap,packet));
  assert.throws(()=>inspectComparison(gap,fixed,send(gap)));
  for (const edit of [
    p=>delete p.bundles.retry, p=>p.bundles.currency=p.bundles.post,
    p=>p.report.affected--, p=>p.report.byRule.collision--,
    p=>p.report.beforeSha256=p.report.afterSha256, p=>p.report.unexpected=[],
    p=>p.report.references.post.receiptId='', p=>p.format='callback-review/v1'
  ]) {
    const changed=structuredClone(packet);
    edit(changed);
    assert.throws(()=>inspectComparison(gap,fixed,changed));
  }
});

test('edits unrelated to the changed payments still invalidate the comparison',()=>{
  const unrelated={...gap[0],merchant:'extra'};
  const a=[...gap,unrelated], b=[...fixed,unrelated];
  const p=sendComparison(a,b);
  unrelated.amount++;
  assert.deepEqual(p.report.byRule,sendComparison(a,b).report.byRule);
  assert.throws(()=>inspectComparison(a,b,p));
});

test('command accepts only one stdin and fails without printing local data',()=>{
  const absolute=n=>fileURLToPath(new URL('../'+n,import.meta.url));
  const cli=absolute('scripts/compare.mjs');
  const file=absolute('samples/gap.json');
  for (const args of [['send','-','-'],['receive',file,file,'-'],['send','-',file]]) {
    const run=spawnSync(process.execPath,[cli,...args],{input:'{"merchant":"privateStore"}',encoding:'utf8'});
    assert.equal(run.status,1);
    assert.equal(run.stdout,'');
    assert.doesNotMatch(run.stderr,/privateStore|T80/);
  }
});
