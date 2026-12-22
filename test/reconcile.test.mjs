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
test('duplicate financial fields are refused even if the values agree',()=>{
  const raw=JSON.stringify(capture);
  for (const name of Object.keys(capture)) {
    const extra=JSON.stringify(name)+':'+JSON.stringify(capture[name]);
    assert.throws(()=>parseInput('['+raw+','+raw.slice(0,-1)+','+extra+'}]'),/Duplicate field/);
  }
  assert.throws(()=>parseInput('[{"amount":101,"amount":102}]'),/Duplicate field/);
  assert.throws(()=>parseInput('[{"amount":101,"\\u0061mount" : 102}]'),/Duplicate field/);
  assert.throws(()=>parseInput('[{"event":"A","event":"B"}]'),/Duplicate field/);
});
test('field names are scoped to their own object and string data stays opaque',()=>{
  const tricky=[{event:'{"event":1}',payment:'"x":',other:{event:'}}{'}},{event:'b'}];
  assert.deepEqual(parseInput(JSON.stringify(tricky)),tricky);
  assert.deepEqual(parseInput(JSON.stringify([capture,capture])),[capture,capture]);
  assert.throws(()=>parseInput('[{"event":"A", "other":{"k":1,"k":2}}]'),/Duplicate field/);
  assert.throws(()=>parseInput('[{"event":"A",}]'),SyntaxError);
});
test('all mandatory fields belong to the record itself',()=>{
  for (const k of Object.keys(capture)) {
    const event=Object.assign(Object.create({[k]:capture[k]}),capture,{other:1});
    delete event[k];
    assert.throws(()=>replay([event]),/invalid fields/);
  }
});
test('all 720 callback orders resolve a mixed dispute and preserve isolated payments',()=>{
  const events=[capture,{...capture,event:'2'},refund('A',300),refund('B',250),
    {...capture,payment:'Q',amount:401},{...capture,merchant:'B'}];
  const expected=JSON.stringify(replay(events));
  let n=0;
  for (const order of permutations(events)) {
    assert.equal(JSON.stringify(replay(order)),expected);
    n++;
  }
  assert.equal(n,720);
  assert.deepEqual(replay(events).payments.map(p=>p.status),['HOLD','HOLD','READY']);
  assert.deepEqual(replay(events).totals,[{merchant:'B',currency:'USD',net:'500'}]);
});
test('mixed parent, retry, missing-capture and currency outcomes are independent of arrival order',()=>{
  const events=[capture,refund('A',280),refund('B',260),{...refund('C1',5),parent:'C2'},
                {...capture,event:'9'}, {...capture,event:'x',operation:'X',currency:'EUR'}];
  const expected=JSON.stringify(replay(events));
  let n=0;
  for (const order of permutations(events)) {
    assert.equal(JSON.stringify(replay(order)),expected);
    n++;
  }
  assert.equal(n,720);
  assert.equal(one(...events).status,'HOLD');
  assert.deepEqual(one(...events).evidence.map(r=>r.rule),['retry','currency','missing']);
  assert.deepEqual(pick(one(...events.slice(0,-1)),'overdraw').witness,['A','B']);
  assert.equal(one(...events.slice(0,-1)).status,'HOLD');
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

import {compareCuts,withReceipts} from '../src/changes.mjs';

test('a single late refund removes the entire earlier payment from ready totals',()=>{
  const d=withReceipts(compareCuts(batch,9,10));
  assert.deepEqual(d.totalChanges,[{merchant:'elm',currency:'USD',delta:'-2280'}]);
  assert.deepEqual(d.changes,[{merchant:'elm',payment:'T22',
    before:{status:'READY',currency:'USD',net:'2280',rules:['post']},
    after:{status:'HOLD',currency:'USD',net:null,rules:['overdraw']}}]);
  assert.deepEqual(Object.keys(d.references),['overdraw','post']);
  assert.equal(d.references.overdraw.query,'overdraw partial');
  assert.equal(d.references.post.path,'evidence/post.receipt.json');
  assert.ok(!JSON.stringify(d).includes('"operation"'));
});

test('a different payment can invalidate a prior candidate via event reuse',()=>{
  const events=[capture,{...capture,merchant:'B'},{...capture,payment:'Q'}];
  const d=compareCuts(events,2,3);
  assert.deepEqual(d.changes.map(c=>[c.payment,c.before?.status,c.after.status]),
                   [['P','READY','HOLD'],['Q',undefined,'HOLD']]);
  assert.deepEqual(d.totalChanges,[{merchant:'A',currency:'USD',delta:'-500'}]);
  assert.deepEqual(d.changes[0].after.rules,['collision']);
});

test('all 153 pairs of fixture cuts reproduce independent changes to total balances',()=>{
  const balances=events=>Object.fromEntries(replay(events).totals.map(x=>[x.merchant+'/'+x.currency,BigInt(x.net)]));
  let n=0;
  for (let end=0;end<=batch.length;end++) for (let start=0;start<=end;start++) {
    const a=balances(batch.slice(0,start)), b=balances(batch.slice(0,end));
    const delta=compareCuts(batch,start,end);
    const actual=Object.fromEntries(delta.totalChanges.map(x=>[x.merchant+'/'+x.currency,BigInt(x.delta)]));
    for (const k of new Set([...Object.keys(a),...Object.keys(b),...Object.keys(actual)]))
      assert.equal((a[k]??0n)+(actual[k]??0n),b[k]??0n);
    if (start===end) assert.deepEqual(delta.changes,[]);
    n++;
  }
  assert.equal(n,153);
  assert.deepEqual(Object.keys(withReceipts(compareCuts(batch,0,16)).references),
                   ['collision','currency','missing','overdraw','post','retry']);
});

test('retry-only changes are visible without moving the ready total',()=>{
  const d=compareCuts(batch,3,4);
  assert.equal(d.changes.length,1);
  assert.deepEqual(d.changes[0].after.rules,['post','retry']);
  assert.deepEqual(d.totalChanges,[]);
  assert.deepEqual(compareCuts(batch,4,5).changes,[]);
});

test('large changes stay exact and currencies never cancel one another',()=>{
  const x={...capture,amount:Number.MAX_SAFE_INTEGER};
  const y={...x,payment:'Q',event:'2'};
  const z={...x,payment:'R',event:'3',currency:'EUR'};
  assert.deepEqual(compareCuts([x,y,z],0,3).totalChanges,[
    {merchant:'A',currency:'EUR',delta:'9007199254740991'},
    {merchant:'A',currency:'USD',delta:'18014398509481982'}]);
  for (const cuts of [[0,4],[2,1],[-1,1],[0,0.5],[NaN,1]]) assert.throws(()=>compareCuts([x,y,z],...cuts));
});

test('changed evidence fails before a report can be emitted',()=>{
  const d=compareCuts(batch,9,10);
  for (const target of ['overdraw.receipt.json','post.cite.json','manifest.json','skills.v5']) {
    const load=file=>{
      const raw=readFileSync(new URL('../evidence/'+file,import.meta.url));
      if (file!==target) return raw;
      if (file==='skills.v5' || file.endsWith('.receipt.json')) return Buffer.concat([raw,Buffer.from(' ')]);
      const x=JSON.parse(raw);
      if (file==='manifest.json') x.cards.overdraw.query='other';
      else x.pack.stateRoot='different';
      return Buffer.from(JSON.stringify(x));
    };
    assert.throws(()=>withReceipts(d,load),/mismatch/);
  }
});
