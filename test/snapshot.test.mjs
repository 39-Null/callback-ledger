import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import test from 'node:test';
import {digest,read,root} from '../scripts/tools.mjs';
import {send,unpack} from '../scripts/transfer.mjs';
import {sendSnapshot,inspectSnapshot,receiveSnapshot} from '../scripts/snapshot.mjs';
import {replay} from '../src/reconcile.mjs';

const fixture=name=>read(join(root,'samples',name+'.json'));
const relay=fixture('relay'), sorted=fixture('relay-sorted'), gap=fixture('gap');
const sent=sendSnapshot(relay);
const id=e=>e.merchant+'/'+e.payment;
function checkRows(batch,cases) {
  const {payments}=replay(batch);
  const unresolved=payments.filter(p=>p.status!=='READY').map(id).sort();
  assert.deepEqual(cases.map(c=>id(batch[c.firstSeen-1])).sort(),unresolved);
  let prior=0;
  for (const {firstSeen,rule,status,scope,rows} of cases) {
    const target=id(batch[firstSeen-1]);
    assert.equal(firstSeen,1+batch.findIndex(e=>id(e)===target));
    assert.ok(firstSeen>prior);
    prior=firstSeen;
    assert.deepEqual(rows,[...new Set(rows)].sort((a,b)=>a-b));
    assert.equal(scope,rule==='missing'?'batch':'rows');
    const source=scope==='batch'?batch:rows.map(n=>batch[n-1]);
    const p=replay(source).payments.find(p=>id(p)===target);
    assert.equal(p.status,status);
    assert.ok(p.evidence.some(a=>a.rule===rule));
  }
}

test('amount-sorted export keeps all decisions and reports local positions',()=>{
  assert.deepEqual(sendSnapshot(sorted),sent);
  const cases=inspectSnapshot(sorted,sent);
  assert.deepEqual(cases.map(c=>[c.firstSeen,c.rule,c.rows]),[
    [2,'missing',[2]],[4,'overdraw',[6,7,10]],[8,'currency',[8,9]],[14,'collision',[14,15]]
  ]);
  checkRows(sorted,cases);
});

test('100 deterministic row permutations preserve the envelope and local witnesses',()=>{
  const copy=structuredClone(relay);
  let seed=91;
  for (let run=0;run<100;run++) {
    const batch=relay.slice();
    for (let i=batch.length-1;i>0;i--) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const j=seed%(i+1);
      [batch[i],batch[j]]=[batch[j],batch[i]];
    }
    assert.deepEqual(sendSnapshot(batch),sent);
    checkRows(batch,inspectSnapshot(batch,sent));
  }
  assert.deepEqual(relay,copy);
});

function *orders(xs) {
  if (!xs.length) yield [];
  for (const [i,x] of xs.entries())
    for (const tail of orders(xs.filter((_,j)=>i!==j))) yield [x,...tail];
}

test('all 120 orders of a cross-payment collision use one proof for both targets',()=>{
  const shared=sendSnapshot(gap);
  assert.deepEqual(Object.keys(shared.packet.bundles),['collision']);
  let count=0;
  for (const batch of orders(gap)) {
    const cases=inspectSnapshot(batch,shared);
    checkRows(batch,cases);
    assert.deepEqual(cases[0].rows,cases[1].rows);
    assert.deepEqual(cases[0].rows,batch.flatMap((e,i)=>e.event==='d'?[i+1]:[]));
    count++;
  }
  assert.equal(count,120);
});

test('ready amount and identity changes with unchanged findings still fail',async()=>{
  const baseline=send(relay);
  for (const patch of [{amount:13},{currency:'GBP'},{merchant:'fir'},{payment:'T18'},
                       {operation:'c1'},{event:'b'}]) {
    const changed=structuredClone(relay);
    Object.assign(changed.at(-1),patch);
    unpack(changed,baseline);
    await assert.rejects(receiveSnapshot(changed,sent),/Different snapshot/);
  }
  const updated=structuredClone(relay);
  updated[12].parent='C7';
  assert.throws(()=>inspectSnapshot(updated,sent),/Different snapshot/);
});

test('multiplicity matters even when row count and payment outcome stay the same',()=>{
  const [a,b]=relay.slice(3,5);
  const batch=[a,b,a], packet=sendSnapshot(batch);
  assert.deepEqual(inspectSnapshot([b,a,a],packet),[]);
  for (const other of [[a,b],[b,a,b],[a,b,a,a]])
    assert.throws(()=>inspectSnapshot(other,packet),/Different snapshot/);
  assert.deepEqual(inspectSnapshot([],sendSnapshot([])),[]);
  assert.equal(sendSnapshot([]).batchSha256,digest('callback-snapshot/v1\n'));
});

test('strict versions, pinned receipts and canonical cases are enforced',async()=>{
  assert.throws(()=>unpack(relay,sent));
  assert.throws(()=>inspectSnapshot(relay,send(relay)));
  for (const change of [
    p=>p.format+='x',p=>p.path='local',p=>delete p.batchSha256,
    p=>p.packet.report.cases[0].rows.reverse(),p=>p.packet.image+='X',
    p=>p.packet.bundles.missing+=' ',p=>p.packet.manifest+=' ',p=>p.packet.extra={}
  ]) {
    const p=structuredClone(sent);
    change(p);
    await assert.rejects(receiveSnapshot(relay,p));
  }
});

test('reject invalid callback shapes and sparse arrays before sorting',()=>{
  for (const bad of [null,{},Array(2),[null],[{...relay[0],parent:null}],
                     [{...gap[0],amount:1.3}],[{...gap[0],other:true}]])
    assert.throws(()=>sendSnapshot(bad));
});

test('CLI reads a BOM, rejects ambiguous streams, duplicate fields and fractional tokens',()=>{
  const cli=(args,input)=>spawnSync(process.execPath,['scripts/snapshot.mjs',...args],
    {cwd:root,encoding:'utf8',input});
  const args=['send','-'], raw=JSON.stringify(relay);
  const run=cli(args,'\uFEFF'+raw);
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout),sent);
  for (const [flags,body] of [
    [['receive','-','-'],raw],[['send','-','extra'],raw],[args,'{'],
    [args,raw.replace('"elm"','"secret-name","merchant":"elm"')],
    [args,raw.replace('140','140.000000000000001')]
  ]) {
    const failed=cli(flags,body);
    assert.equal(failed.status,1);
    assert.equal(failed.stdout,'');
    assert.doesNotMatch(failed.stderr,/elm|secret-name/);
  }
});
