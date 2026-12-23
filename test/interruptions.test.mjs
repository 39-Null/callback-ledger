import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {replay} from '../src/reconcile.mjs';
import {interruptions,explainInterruptions} from '../src/interruptions.mjs';

const sample=name=>JSON.parse(readFileSync(new URL('../samples/'+name+'.json',import.meta.url)));
const gap=sample('gap');
const cap=(payment,event,op=event)=>({merchant:'privateMerchant',payment,event,
  operation:op,currency:'CAD',amount:928317,kind:'capture'});
const refund=(p,event,parent)=>({...cap(p,event),kind:'refund',parent,amount:100});

// Independent oracle. Find runs of non-READY snapshots after first readiness.
// Every cut rebuilds the full ledger from scratch, without timeline or partition.
function oracle(rows) {
  const byKey=new Map();
  for (let i=0;i<rows.length;i++) {
    const key=e=>e.merchant+'/'+e.payment;
    if (!byKey.has(key(rows[i]))) byKey.set(key(rows[i]),{firstSeen:i+1,list:[]});
    for (const p of replay(rows.slice(0,i+1)).payments) {
      const rules=[...new Set(p.evidence.map(e=>e.rule))].sort();
      byKey.get(key(p)).list.push({from:i+1,status:p.status,rules});
    }
  }
  const findings=[];
  let restored=0,open=0;
  for (const {firstSeen,list} of byKey.values()) {
    const episodes=[];
    let unavailable=0;
    let i=list.findIndex(x=>x.status==='READY');
    if (i<0) continue;
    while (i<list.length) {
      if (list[i].status==='READY') { i++; continue; }
      const first=i;
      while (i<list.length && list[i].status!=='READY') i++;
      const states=list.slice(first,i).filter((s,j,a)=>!j ||
        s.status!==a[j-1].status || String(s.rules)!==String(a[j-1].rules));
      episodes.push({from:list[first].from,resumedAt:list[i]?.from??null,states});
      unavailable+=i-first;
      if (i===list.length) open++;
      else restored++;
    }
    if (episodes.length) findings.push({firstSeen,unavailable,episodes});
  }
  return {records:rows.length,payments:byKey.size,affected:findings.length,restored,open,findings};
}

function* orders(rows) {
  if (!rows.length) { yield []; return; }
  for (const [i,row] of rows.entries()) {
    const others=rows.filter((_,n)=>n!==i);
    for (const rest of orders(others)) yield [row,...rest];
  }
}

test('a restored gap, a retry and a later collision have distinct effects',()=>{
  const report=interruptions(gap);
  assert.deepEqual(report,oracle(gap));
  assert.deepEqual(report.findings[0].episodes.map(e=>[e.from,e.resumedAt]),[[2,3],[5,null]]);
  assert.deepEqual(interruptions(sample('relay')),oracle(sample('relay')));
});

test('full snapshot replay agrees for all 5040 orders of 7 deliveries',()=>{
  const rows=[...gap,{...gap[0],payment:'T91',event:'e'},{...gap[4],merchant:'fir'}];
  let count=0;
  for (const batch of orders(rows)) {
    assert.deepEqual(interruptions(batch),oracle(batch));
    count++;
  }
  assert.equal(count,5040);
});

test('a held payment can still taint a second and a third through new events',()=>{
  const rows=[cap('A','x'),cap('B','y'),cap('C','z'),cap('A','x','other'),
    cap('A','shared'),cap('B','shared'),cap('C','shared')];
  assert.deepEqual(interruptions(rows),oracle(rows));
  assert.deepEqual(interruptions(rows).findings.map(f=>f.episodes[0].from),[4,6,7]);
});

test('repeated interruptions count global cuts and preserve changing reasons',()=>{
  const rows=[cap('A','a'),refund('A','r1','b'),cap('B','c'),cap('A','b'),refund('A','r2','d'),
    {...cap('A','d'),amount:50},{...cap('A','f'),currency:'USD'},cap('B','d')];
  const report=interruptions(rows);
  assert.deepEqual(report,oracle(rows));
  assert.equal(report.findings[0].unavailable,6);
  assert.deepEqual(report.findings[0].episodes[1].states.map(s=>s.rules),
                   [['missing'],['overdraw'],['currency'],['collision']]);
});

test('a late conflicting event on another merchant leaves this payment alone',()=>{
  const rows=[cap('A','a'),{...cap('B','a'),merchant:'other'},refund('C','k','absent')];
  assert.deepEqual(interruptions(rows),oracle(rows));
  assert.deepEqual(explainInterruptions(rows).references,{});
  assert.deepEqual(interruptions([]),oracle([]));
});

test('the batch report exposes only positions and fixed rule metadata',()=>{
  const rows=[cap('privatePayment','privateEvent'),refund('privatePayment','secretRefund','noParent')];
  const out=explainInterruptions(rows);
  assert.deepEqual(Object.keys(out.references),['missing','post']);
  for (const row of rows) for (const k of ['merchant','payment','operation','event','currency','parent','amount']) {
    if (k in row) assert.ok(!JSON.stringify(out).includes(String(row[k])));
  }
  const load=name=>readFileSync(new URL('../evidence/'+name,import.meta.url));
  assert.throws(()=>explainInterruptions(rows,n=>load(n==='missing.cite.json'?'post.cite.json':n)),/Evidence mismatch/);
});

test('a malformed final input yields no partial output or callback dump',()=>{
  const rows=[...gap,cap('privatePayment','privateEvent')];
  const cmd=fileURLToPath(new URL('../src/interruptions.mjs',import.meta.url));
  const input=JSON.stringify(rows).replace('"amount":928317','"amount":928317,"amount":1');
  const bad=spawnSync(process.execPath,[cmd,'-'],{input,encoding:'utf8'});
  assert.equal(bad.status,1);
  assert.equal(bad.stdout,'');
  assert.match(bad.stderr,/Duplicate field/);
  assert.doesNotMatch(bad.stderr,/private/);
  assert.throws(()=>interruptions([...gap,{...gap[0],amount:0}]),/Record 6/);
  const good=spawnSync(process.execPath,[cmd,'-'],{input:JSON.stringify(gap),encoding:'utf8'});
  assert.equal(good.status,0);
  assert.deepEqual(JSON.parse(good.stdout),explainInterruptions(gap));
});
