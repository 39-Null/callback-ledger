import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {read,root} from '../scripts/tools.mjs';
import {compareExports,explainExports} from '../src/difference.mjs';
import {replay} from '../src/reconcile.mjs';
import {compareCuts} from '../src/changes.mjs';

const sample=name=>read(join(root,'samples',name+'.json'));
const a=sample('gap'), b=sample('resolved'), relay=sample('relay');
const cap=a[0];

test('an untouched payment recovers when a peer stops claiming an event',()=>{
  const r=explainExports(a,b);
  assert.equal(r.matched,4);
  assert.deepEqual(r.changes.map(c=>[c.payment,c.removed,c.added,c.before.status,
    c.after.status,c.after.net,c.sharedEvents]),[
    ['T80',[],[],'HOLD','READY','900',['d']],
    ['T91',[5],[1],'HOLD','READY','60',['d']]
  ]);
  assert.deepEqual(r.shared,[{merchant:'oak',event:'d',
    before:[{payment:'T80',row:4},{payment:'T91',row:5}],
    after:[{payment:'T80',row:4}]}]);
  assert.deepEqual(r.totalChanges,[{merchant:'oak',currency:'EUR',delta:'960'}]);
  assert.deepEqual(Object.keys(r.references),['collision','post','retry']);
  const reverse=compareExports(b,a);
  assert.equal(reverse.totalChanges[0].delta,'-960');
  assert.equal(reverse.changes[0].after.status,'HOLD');
  assert.deepEqual(reverse.shared[0].after,r.shared[0].before);
});

test('field order and row order do not change a snapshot',()=>{
  const ordered=sample('relay-sorted').map(e=>Object.fromEntries(Object.entries(e).reverse()));
  const r=explainExports(relay,ordered);
  assert.deepEqual([r.matched,r.changes,r.shared,r.totalChanges,r.references],[16,[],[],[],{}]);
  assert.deepEqual(compareExports([],[]),{beforeRows:0,afterRows:0,matched:0,
    changes:[],shared:[],totalChanges:[]});
});

test('the earliest identical copies pair off, with no inferred corrections',()=>{
  const r=compareExports([cap,a[2],cap,cap],[a[2],cap,{...cap,amount:300}]);
  assert.equal(r.matched,2);
  assert.deepEqual(r.changes[0].removed,[3,4]);
  assert.deepEqual(r.changes[0].added,[3]);
  assert.equal(r.changes[0].after.status,'HOLD');
  const dup=compareExports([cap],[cap,cap,cap]);
  assert.deepEqual(dup.changes[0].added,[2,3]);
  assert.deepEqual(dup.totalChanges,[]);
  assert.deepEqual(dup.changes[0].after.rules,['post','retry']);
});

test('replacing one peer by another preserves the shared event and identifies all claimants',()=>{
  const x={...cap,payment:'x'}, y={...cap,payment:'y'}, z={...cap,payment:'z'};
  const r=compareExports([x,y,x],[z,x,x]);
  assert.deepEqual(r.changes.map(c=>c.payment),['x','y','z']);
  assert.deepEqual(r.changes[0].sharedEvents,['a']);
  assert.deepEqual(r.changes[0].added,[]);
  assert.equal(r.changes[1].after,null);
  assert.equal(r.changes[2].before,null);
  assert.equal(r.shared[0].after.length,2);
  assert.deepEqual(r.totalChanges,[]);
  assert.deepEqual(compareExports([x,y],[x,x,y]).shared,[]);
  assert.deepEqual(compareExports([x],[x,{...y,merchant:'m'}]).shared,[]);
});

test('amount deltas retain integer precision and stay separated by merchant and currency',()=>{
  const m=Number.MAX_SAFE_INTEGER;
  const left=[{...cap,amount:m},{...cap,event:'b',operation:'C2',amount:m}];
  const right=[{...cap,merchant:'ash',amount:m},{...cap,currency:'USD'}];
  const r=compareExports(left,right);
  assert.deepEqual(r.totalChanges,[
    {merchant:'ash',currency:'EUR',delta:String(m)},
    {merchant:'oak',currency:'EUR',delta:'-18014398509481982'},
    {merchant:'oak',currency:'USD',delta:'900'}
  ]);
  assert.deepEqual(r.changes[1].removed,[1,2]);
  assert.equal(r.changes[0].before,null);
  assert.equal(compareExports([cap],[]).changes[0].after,null);
});

test('a fully refunded payment and an absent payment remain distinguishable',()=>{
  const r=compareExports([a[1],a[2]],[]);
  assert.equal(r.changes[0].before.net,'0');
  assert.equal(r.changes[0].after,null);
  assert.deepEqual(r.totalChanges,[]);
});

test('all contiguous cut pairs agree with the arrival-cut accounting and explain every rule',()=>{
  for (let i=0;i<=relay.length;i++) for (let j=i;j<=relay.length;j++) {
    const r=compareExports(relay.slice(0,i),relay.slice(0,j));
    const cut=compareCuts(relay,i,j);
    assert.equal(r.matched,i);
    assert.deepEqual(r.totalChanges,cut.totalChanges);
    for (const c of cut.changes) {
      const pair=r.changes.find(x=>x.payment===c.payment && x.merchant===c.merchant);
      assert.deepEqual(pair.before,c.before);
      assert.deepEqual(pair.after,c.after);
    }
  }
  const report=explainExports(relay,[]);
  assert.deepEqual(Object.keys(report.references),['collision','currency','missing','overdraw','post','retry']);
});

test('row witnesses agree with independent greedy matching on 400 small export pairs',()=>{
  // Scan candidate rows directly rather than sharing the production tuple index.
  let seed=1441;
  const pick=n=>((seed=Math.imul(seed,1664525)+1013904223>>>0)%n);
  const pool=[...relay,...a,...b];
  const batch=()=>Array.from({length:pick(17)},()=>({...pool[pick(pool.length)]}));
  for (let t=0;t<400;t++) {
    const left=batch(),right=batch();
    const used=new Set(), drops=[];
    for (const [i,x] of left.entries()) {
      const j=right.findIndex((y,k)=>!used.has(k) &&
        Object.keys(x).length===Object.keys(y).length && Object.keys(x).every(n=>x[n]===y[n]));
      if (j===-1) drops.push(i+1);
      else used.add(j);
    }
    const added=right.map((_,i)=>i+1).filter(i=>!used.has(i-1));
    const r=compareExports(left,right);
    assert.equal(r.matched,used.size);
    assert.deepEqual(r.changes.flatMap(c=>c.removed).sort((x,y)=>x-y),drops);
    assert.deepEqual(r.changes.flatMap(c=>c.added).sort((x,y)=>x-y),added);
    const l=replay(left).payments, h=replay(right).payments;
    for (const p of [...l,...h]) {
      const same=q=>q.payment===p.payment && q.merchant===p.merchant;
      const c=l.find(same),d=h.find(same);
      if (c?.net!==d?.net || c?.status!==d?.status) assert.ok(r.changes.some(same));
    }
  }
});

test('both inputs and every required receipt are checked, including a resolved rule',()=>{
  assert.throws(()=>compareExports([{...cap,amount:0}],[]),/amount/);
  assert.throws(()=>compareExports([],[{...cap,x:1}]),/fields/);
  assert.throws(()=>compareExports([],new Array(1)),/shape/);
  const load=n=>{
    const file=readFileSync(join(root,'evidence',n));
    return n==='collision.receipt.json'?Buffer.concat([file,Buffer.from(' ')]):file;
  };
  assert.throws(()=>explainExports(a,b,load),/Evidence mismatch/);
});

test('CLI accepts a single stdin and rejects duplicate keys without partial output',()=>{
  const cmd=(args,input='')=>spawnSync(process.execPath,['src/difference.mjs',...args],
    {cwd:root,input,encoding:'utf8',timeout:12000});
  const ok=cmd(['samples/gap.json','-'],'\uFEFF'+JSON.stringify(b));
  assert.equal(ok.status,0,ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout),explainExports(a,b));
  for (const r of [cmd(['-','-']),cmd(['-','samples/gap.json'],'[{"amount":12,"amount":13}]'),
                    cmd(['samples/gap.json','-'],'bad data')]) {
    assert.equal(r.status,1);
    assert.equal(r.stdout,'');
  }
});
