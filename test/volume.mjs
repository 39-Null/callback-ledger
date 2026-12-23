import assert from 'node:assert/strict';
import {explainInterruptions} from '../src/interruptions.mjs';
import {timeline} from '../src/timeline.mjs';

const p=10000;
const batch=[];
for(let i=0;i<p;i++) batch.push({merchant:'client',payment:'P'+i,event:'C'+i,
 operation:'cap',kind:'capture',amount:1,currency:'USD'});
for(let i=0;i<p;i++) batch.push({...batch[i],event:'R'+i,operation:'refund',kind:'refund',parent:'later'});
for(let i=0;i<p;i++) batch.push({...batch[i],event:'E'+i,operation:'later'});
// All owners claim a shared ID under a settled operation. The first
// reused ID interrupts both claimants, then just one new owner at a time.
for(let i=0;i<p;i++) batch.push({...batch[i],event:'shared'});
const report=explainInterruptions(batch);
assert.deepEqual([report.records,report.payments,report.affected,report.restored,report.open],
                 [4*p,p,p,p,p]);
let intervals=0;
for(let i=0;i<p;i++) {
  const f=report.findings[i], cross=3*p+Math.max(1,i)+1;
  assert.deepEqual(f,{firstSeen:i+1,unavailable:p+4*p-cross+1,episodes:[
    {from:p+i+1,resumedAt:2*p+i+1,states:[{from:p+i+1,status:'PENDING',rules:['missing']}]},
    {from:cross,resumedAt:null,states:[{from:cross,status:'HOLD',rules:['collision']}]}
  ]});
  intervals+=f.episodes.length;
}
for(const i of [0,1,2,23,441,p-1]) {
  const t=timeline(batch,'client','P'+i);
  const f=report.findings[i];
  assert.deepEqual(t.windows.filter(w=>w.status!=='READY').map(w=>w.from),
                   f.episodes.map(e=>e.from));
}
assert.deepEqual(Object.keys(report.references),['collision','missing','post']);
console.log(JSON.stringify({payments:p,records:report.records,restored:report.restored,
  open:report.open,intervals,controlTimelines:6,source:'synthetic',rules:Object.keys(report.references)}));
