import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseInput,replay} from '../src/reconcile.mjs';

const batch=parseInput(readFileSync(new URL('../samples/relay.json',import.meta.url),'utf8'));
const capture={merchant:'A',payment:'P',kind:'capture',event:'1',operation:'C',amount:500,currency:'USD'};
const refund=(operation,amount)=>({...capture,kind:'refund',operation,event:'r'+operation,parent:'C',amount});
const one=(...events)=>replay(events).payments[0];
const pick=(p,rule)=>p.evidence.find(f=>f.rule===rule);
function* permutations(input) {
  if (!input.length) yield [];
  for (const [i,item] of input.entries()) {
    const rest=input.slice();
    rest.splice(i,1);
    for (const tail of permutations(rest)) yield [item,...tail];
  }
}

test('sample gives two independent totals and withholds four payments',()=>{
  const r=replay(batch);
  assert.deepEqual(r.totals,[{merchant:'ash',currency:'EUR',net:'12'},
                            {merchant:'elm',currency:'USD',net:'620'}]);
  assert.deepEqual(r.payments.map(p=>p.status),['READY','READY','HOLD','HOLD','PENDING','HOLD']);
  assert.deepEqual(Object.keys(r.ruleEvidence),['collision','currency','missing','overdraw','post','retry']);
});
test('cut at two refunds, then replay after the capture',()=>{
  const early=replay(batch.slice(0,2));
  assert.deepEqual(early.totals,[]);
  assert.equal(early.payments[0].status,'PENDING');
  assert.equal(replay(batch.slice(0,3)).payments[0].net,'620');
});
test('every one of 120 delivery orders has byte-identical JSON',()=>{
  const events=batch.slice(0,5);
  const expected=JSON.stringify(replay(events));
  let count=0;
  for(const order of permutations(events)) {
    assert.equal(JSON.stringify(replay(order)),expected);
    count++;
  }
  assert.equal(count,120);
});
test('retries may use another event ID, equal amounts alone never deduplicate',()=>{
  const different={...capture,operation:'other',event:'3'};
  const p=one(capture,capture,{...capture,event:'2'},different);
  assert.equal(p.net,'1000');
  assert.equal(pick(p,'retry').suppressed,2);
  assert.deepEqual(p.operations[0].events,['1','2']);
});
test('exact retries of a refund do not exhaust the cap',()=>{
  const r=refund('x',450);
  assert.equal(one(capture,r,r,{...r,event:'3'}).net,'50');
});
test('reused event IDs taint both payments irrespective of input order',()=>{
  const other={...capture,payment:'Q'};
  const tx=replay([other,capture]);
  assert.ok(tx.payments.every(p=>p.status==='HOLD'&&p.net===null));
  assert.deepEqual(tx.totals,[]);
  assert.deepEqual(tx,replay([capture,other]));
});
test('disagreeing operations stay blocked even with a majority of matching retries',()=>{
  const changed={...capture,event:'2',amount:600};
  const p=one(capture,changed,capture,capture);
  assert.equal(p.status,'HOLD');
  assert.equal(pick(p,'collision').claims.length,2);
});
test('same IDs in another merchant are independent',()=>{
  assert.equal(replay([capture,{...capture,merchant:'B'}]).totals.length,2);
});
test('currency conflicts outrank pending parents and prevent comparison',()=>{
  const bad={...refund('bad',990),currency:'EUR'};
  const p=one(capture,bad,{...refund('x',5),parent:'unknown'});
  assert.equal(p.status,'HOLD');
  assert.ok(pick(p,'currency') && pick(p,'missing'));
  assert.ok(!pick(p,'overdraw'));
});
test('a parent in another payment cannot clear an orphan',()=>{
  const p=one({...capture,payment:'Q'},refund('r',20));
  assert.equal(p.status,'PENDING');
});
test('a capture can be fully refunded',()=>{
  const p=one(capture,refund('x',450),refund('y',50));
  assert.equal(p.status,'READY');
  assert.equal(p.net,'0');
});
test('positive payment balance cannot mask an over-refunded capture',()=>{
  const p=replay(batch).payments.find(p=>p.payment==='T22');
  assert.deepEqual(pick(p,'overdraw'),{rule:'overdraw',parent:'C2',cap:'500',
     refunded:'670',excess:'170',witness:['R2','R3']});
  assert.equal(p.net,null);
});
test('the minimum witness matches exhaustive subsets over 100 synthetic payments',()=>{
  for (let i=0;i<100;i++) {
    const amounts=Array.from({length:7},(_,j)=>1+((i+19)*(j+5)*37)%260);
    const payments=amounts.map((n,j)=>refund(String(j),n));
    const f=pick(one(capture,...payments),'overdraw');
    let best=Infinity;
    for(let mask=1;mask<128;mask++) {
      const subset=amounts.filter((_,j)=>mask>>j&1);
      if(subset.reduce((a,b)=>a+b,0)>500) best=Math.min(best,subset.length);
    }
    assert.equal(f?.witness.length??Infinity,best);
    if(f) assert.ok(f.witness.reduce((s,k)=>s+amounts[Number(k)],0)>500);
  }
});
test('safe inputs accumulate to an exact amount beyond Number.MAX_SAFE_INTEGER',()=>{
  const big={...capture,amount:9007199254740991};
  assert.equal(one(big,{...big,event:'2',operation:'D'}).net,'18014398509481982');
});
test('money tokens never round silently',()=>{
  for(const bad of ['2.00000000000000001','0','-500','"42"','1e4','1.1'])
    assert.throws(()=>parseInput('[{"amount":'+bad+'}]'));
});
test('malformed records fail atomically',()=>{
  for (const bad of [{amount:1.1},{amount:0},{amount:2**54},{kind:'refund'},{kind:'sale'},
                    {currency:'usd'},{card:'synthetic'},{parent:'extra'},{merchant:''}])
    assert.throws(()=>replay([capture,{...capture,...bad}]));
  assert.throws(()=>replay([null]));
  assert.throws(()=>replay({}));
});
test('a complete batch replay preserves balances and dispute status',()=>{
  const r=replay(batch), twice=replay([...batch,...batch]);
  assert.deepEqual(twice.totals,r.totals);
  assert.deepEqual(twice.payments.map(p=>p.status),r.payments.map(p=>p.status));
  assert.deepEqual(replay([...batch].reverse()),r);
});
