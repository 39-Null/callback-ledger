import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseInput,replay} from '../src/reconcile.mjs';
import {compareCuts} from '../src/changes.mjs';
import {timeline,explainTimeline} from '../src/timeline.mjs';

const fixture=parseInput(readFileSync(new URL('../samples/relay.json',import.meta.url),'utf8'));
const charge={merchant:'mPrivate',payment:'pPrivate',event:'ePrivate',operation:'cPrivate',
              kind:'capture',amount:132467,currency:'EUR'};
const back=(tag,amount,parent=charge.operation)=>({...charge,event:'evt'+tag,kind:'refund',
    operation:'ref'+tag,amount,parent});
const windows=rows=>timeline(rows,charge.merchant,charge.payment).windows;

// Independent oracle. Recompute the full multi-merchant graph for every prefix.
function reference(rows,merchant=charge.merchant,payment=charge.payment) {
  const out=[];
  for (let i=1;i<=rows.length;++i) {
    const match=replay(rows.slice(0,i)).payments.find(p=>p.merchant===merchant&&p.payment===payment);
    if (!match) continue;
    const rules=[...new Set(match.evidence.map(v=>v.rule))].sort();
    const prev=out.at(-1);
    if (prev && match.status===prev.status && String(prev.rules)===String(rules)) prev.through=i;
    else out.push({from:i,through:i,status:match.status,rules});
  }
  return out;
}

test('every fixture timeline agrees with every prefix, including ignored rows',()=>{
  const rules=new Set();
  for (const {merchant,payment} of replay(fixture).payments) {
    const result=explainTimeline(fixture,merchant,payment);
    assert.deepEqual(result.windows,reference(fixture,merchant,payment));
    for (const w of result.windows) for (const r of w.rules) {
      assert.ok(Object.hasOwn(result.references,r));
      rules.add(r);
    }
  }
  assert.equal(rules.size,6);
});

test('a cleared parent can mask an earlier temporary gap in the endpoint report',()=>{
  const rows=[charge,back('X',57,'second'),{...charge,operation:'second',event:'two',amount:57}];
  assert.deepEqual(compareCuts(rows,1,3).changes,[]);
  assert.deepEqual(windows(rows),[
    {from:1,through:1,status:'READY',rules:['post']},
    {from:2,through:2,status:'PENDING',rules:['missing']},
    {from:3,through:3,status:'READY',rules:['post']}
  ]);
});

test('retry IDs still detect an indirect collision, including reversed arrival',()=>{
  const copy={...charge,event:'alias'};
  const foreign={...copy,payment:'other'};
  const other={...foreign,merchant:'elsewhere'};
  for (const rows of [[charge,copy,other,foreign],[other,foreign,charge,copy],[foreign,copy,charge,other]]) {
    const actual=windows(rows);
    assert.deepEqual(actual,reference(rows));
    assert.deepEqual(actual.at(-1).rules,['collision']);
  }
});

test('720 arrival orders exercise precedence at all 4320 cuts',()=>{
  let count=0;
  function visit(prefix,pool) {
    if (!pool.length) {
      assert.deepEqual(windows(prefix),reference(prefix));
      count++;
      return;
    }
    for (const [i,item] of pool.entries())
      visit(prefix.concat(item),pool.filter((_,j)=>i!==j));
  }
  visit([],[charge,back('A',100000),back('B',40000),back('C',200,'missing'),
            {...charge,operation:'q',event:'q',currency:'USD'},{...charge,event:'again'}]);
  assert.equal(count,720);
});

test('coincident payments, reassigned operations and duplicated identifiers',()=>{
  let state=20027;
  function next(n) {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    return (state>>>9)%n;
  }
  for (let round=0;round<200;round++) {
    const rows=[charge];
    for (let i=1;i<24;i++) {
      const a=next(8), parent=next(3);
      const record=next(3) ? back(a,next(180000)+1,parent?'cPrivate':'D')
          : {...charge,operation:'D',amount:next(100)+1};
      if (!next(3)) record.merchant='other';
      if (!next(4)) record.payment='other';
      if (!next(9)) record.currency='USD';
      record.event='x'+next(12);
      rows.push(next(7)?record:{...rows[next(i)]});
    }
    assert.deepEqual(windows(rows),reference(rows));
  }
});

test('totals at the largest safe input distinguish zero excess from one',()=>{
  const top=Number.MAX_SAFE_INTEGER;
  const rows=[{...charge,amount:top},back('x',top-1),back('y',1),back('z',1)];
  assert.deepEqual(windows(rows),reference(rows));
  assert.equal(windows(rows).at(-1).from,4);
});

test('the report includes no identifiers or amount fields from the fixture',()=>{
  const raw=JSON.stringify(explainTimeline([charge,back('TEST',41)],charge.merchant,charge.payment));
  for (const word of ['Private','evtTEST','refTEST','"amount"','"currency":','"net"','"merchant"','"payment"','"operation"','"event"'])
    assert.ok(!raw.includes(word));
});

test('changed receipt or image prevents even a summary from being emitted',()=>{
  for (const item of ['post.receipt.json','skills.v5']) {
    const read=file=>file===item ? Buffer.from('{}') : readFileSync(new URL('../evidence/'+file,import.meta.url));
    assert.throws(()=>explainTimeline([charge],charge.merchant,charge.payment,read),/mismatch/);
  }
});

test('missing targets and malformed tails fail without a partial answer',()=>{
  assert.throws(()=>windows([]),/not found/);
  assert.throws(()=>timeline([charge],'x','/'),/merchant/);
  const rows=[charge,{...charge,amount:2},{...charge,kind:'unexpected'}];
  assert.throws(()=>windows(rows),/Record 3/);
  const file=fileURLToPath(new URL('../src/timeline.mjs',import.meta.url));
  const proc=spawnSync(process.execPath,[file,'-',charge.merchant+'/'+charge.payment],{
    encoding:'utf8',input:JSON.stringify(rows),windowsHide:true
  });
  assert.equal(proc.status,1);
  assert.equal(proc.stdout,'');
  assert.match(proc.stderr,/Record 3/);
});
