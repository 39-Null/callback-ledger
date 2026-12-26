import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {review,explainReview,checkReview} from '../src/review.mjs';
import {replay} from '../src/reconcile.mjs';

const read=name=>readFileSync(new URL('../'+name,import.meta.url));
const sample=JSON.parse(read('samples/relay.json'));
const cap=(payment,event,amount=100,operation=event)=>({
  merchant:'merchantPrivate',payment,event,operation,amount,currency:'CAD',kind:'capture'
});
const ref=(event,parent,amount=60)=>({...cap('p',event,amount),kind:'refund',parent});
const key=e=>e.merchant+'/'+e.payment;

test('relay includes the orphan payment that was never READY',()=>{
  const report=explainReview(sample);
  assert.deepEqual(report.cases.map(c=>[c.firstSeen,c.rule,c.rows]),[
    [6,'overdraw',[6,9,10]],[11,'collision',[11,12]],
    [13,'missing',[13]],[14,'currency',[14,15]]
  ]);
  assert.deepEqual(checkReview(sample,report),{checked:4,isolated:3,wholeBatch:1});
  assert.deepEqual(Object.keys(report.references),['collision','currency','missing','overdraw']);
  assert.equal(report.cases[2].scope,'batch');
  assert.deepEqual(review([]),{records:0,payments:0,cases:[]});
});

test('every claimant gets a local two-row explanation, including retry events',()=>{
  const rows=[cap('a','old'),cap('a','alias',100,'old'),cap('b','alias'),cap('c','alias'),
      {...cap('d','alias'),merchant:'other'}];
  const report=explainReview(rows);
  assert.deepEqual(report.cases.map(c=>[c.firstSeen,c.rows]),[[1,[2,3]],[3,[2,3]],[4,[2,4]]]);
  assert.equal(checkReview(rows,report).isolated,3);
});

test('choose the shorter overdraw even with another missing parent and retries',()=>{
  const rows=[ref('ra','a'),ref('rb','a'),cap('p','a'),ref('rx','x'),ref('rz','z',101),
    cap('p','z'),ref('rz','z',101)];
  const report=explainReview(rows);
  assert.deepEqual(report.cases,[{firstSeen:1,status:'HOLD',rule:'overdraw',scope:'rows',rows:[5,6]}]);
  assert.equal(checkReview(rows,report).isolated,1);
  assert.deepEqual(review([cap('p','c'),ref('r','c',100)]).cases,[]);
});

test('independent subset oracle across every arrival order of six callbacks',()=>{
  const set=[cap('p','a'),ref('r','a'),ref('s','a'),ref('r','a'),cap('x','t'),cap('y','t')];
  function* orders(xs) {
    if (!xs.length) yield [];
    for (const [i,x] of xs.entries())
      for (const tail of orders(xs.filter((_,j)=>i!==j))) yield [x,...tail];
  }
  // Compute minimum sizes independently by enumerating subsets of deliveries.
  // Relabeling positions cannot change the minimum size.
  const minimum=new Map();
  for (let mask=1;mask<2**set.length;mask++) {
    const subset=set.filter((_,i)=>mask&(1<<i));
    for (const p of replay(subset).payments) if (p.status==='HOLD')
      minimum.set(key(p),Math.min(minimum.get(key(p))??Infinity,subset.length));
  }
  let count=0;
  for (const rows of orders(set)) {
    const result=review(rows);
    assert.equal(result.cases.length,minimum.size);
    for (const c of result.cases) {
      const id=key(rows[c.firstSeen-1]);
      assert.equal(c.rows.length,minimum.get(id));
      const witness=replay(c.rows.map(n=>rows[n-1])).payments.find(p=>key(p)===id);
      assert.equal(witness.status,'HOLD');
      assert.ok(witness.evidence.some(x=>x.rule===c.rule));
    }
    count++;
  }
  assert.equal(count,720);
});

test('a later resolution, a different receipt or dropped case invalidates the handoff',()=>{
  const rows=[ref('r','c'),cap('other','e')];
  const packet=explainReview(rows);
  assert.throws(()=>checkReview([rows[0],cap('p','z',101,'c')],packet),/does not match/);
  assert.throws(()=>checkReview(rows,{...packet,cases:[]}),/does not match/);
  packet.references.missing.receiptId='wrong';
  assert.throws(()=>checkReview(rows,packet),/does not match/);
  assert.throws(()=>review([...rows,{}]),/Record 3/);
});

test('stdin report includes only locators and fixed rules, no original callback details',()=>{
  const doRun=input=>spawnSync(process.execPath,[fileURLToPath(new URL('../src/review.mjs',import.meta.url)),'-'],
    {input,encoding:'utf8'});
  const rows=[cap('secretPayment','privateEvent',231894),cap('next','privateEvent')];
  const result=doRun(JSON.stringify(rows));
  assert.equal(result.status,0);
  assert.doesNotMatch(result.stdout,/merchantPrivate|secretPayment|privateEvent|CAD|231894/);
  assert.equal(checkReview(rows,JSON.parse(result.stdout)).isolated,2);
  const bad=doRun(JSON.stringify([...rows,{}]));
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
});
