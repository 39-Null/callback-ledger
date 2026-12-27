import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {send,unpack} from '../scripts/transfer.mjs';
import {parseInput} from '../src/reconcile.mjs';

const load=path=>readFileSync(new URL('../'+path,import.meta.url));
const get=name=>parseInput(load('samples/'+name+'.json').toString('utf8'));
const sample=get('relay');
const gap=get('gap');
const packet=send(sample);

test('handoff has only pinned evidence and a redacted review',()=>{
  const {rules,files}=unpack(sample,JSON.parse(JSON.stringify(packet)));
  assert.deepEqual(rules,['collision','currency','missing','overdraw']);
  assert.equal(files.size,6);
  assert.deepEqual(files.get('skills.v5'),load('evidence/skills.v5'));
  for (const rule of rules) {
    const name=rule+'.receipt.json';
    assert.equal(files.get(name),load('evidence/'+name).toString('utf8'));
  }
  const text=JSON.stringify(packet.report);
  assert.doesNotMatch(text,/elm|ash|T17|T22|T29|USD|EUR|merchant|paymentId|amount/);
  assert.deepEqual(packet.report.cases.map(c=>c.rows),[[6,9,10],[11,12],[13],[14,15]]);
});

test('two affected payments need only one collision bundle',()=>{
  const result=send(gap);
  assert.deepEqual(Object.keys(result.bundles),['collision']);
  assert.deepEqual(result.report.cases.map(c=>[c.firstSeen,c.rows]),[[1,[4,5]],[5,[4,5]]]);
  assert.deepEqual(unpack(gap,result).rules,['collision']);
});

test('clean batches send no receipt bundles',()=>{
  for (const batch of [[],gap.slice(0,1),sample.slice(0,5)]) {
    const p=send(batch);
    assert.deepEqual(p.bundles,{});
    assert.deepEqual(unpack(batch,p).rules,[]);
  }
});

test('packet cannot identify a batch whose findings did not change',()=>{
  const local=structuredClone(sample);
  local[0].amount+=1;
  assert.deepEqual(send(local),packet);
});

test('missing-parent review must still be pending on the receiver side',()=>{
  const before=gap.slice(0,2);
  const pending=send(before);
  assert.equal(pending.report.cases[0].scope,'batch');
  assert.throws(()=>unpack(gap.slice(0,3),pending));
  assert.throws(()=>unpack(gap,send(gap.slice(0,1))));
});

test('altered decisions, row numbers, pin or noncanonical envelopes are rejected',()=>{
  for (const edit of [
    p=>p.report.cases.pop(),p=>p.report.cases[0].rows.reverse(),
    p=>p.report.cases[0].firstSeen++,p=>p.report.cases[0].scope='batch',
    p=>p.report.records++,p=>p.report.references.collision.path='../out.json',
    p=>p.report.pack.sha256='a'.repeat(64),p=>p.format='unknown',p=>p.image+=' ',
    p=>p.image=Buffer.from('bad image').toString('base64'),
    p=>p.manifest+=' ',p=>p.unrelated='extra',
    p=>delete p.bundles.missing,p=>p.bundles.post=load('evidence/post.receipt.json').toString(),
    p=>p.bundles['../retry']=p.bundles.collision,
    p=>p.bundles.overdraw=p.bundles.missing,p=>p.bundles.overdraw+=' ',
    p=>p.bundles=null,p=>p.report.references.currency.query='different'
  ]) {
    const changed=structuredClone(packet);
    edit(changed);
    assert.throws(()=>unpack(sample,changed));
  }
});

test('sender detects an altered export and never uses filenames from a report',()=>{
  let calls=0;
  assert.throws(()=>send(sample,name=>{
    if (name==='overdraw.receipt.json' && ++calls===2) return Buffer.from('different');
    return load('evidence/'+name);
  }),/Wrong receipt/);
});

test('packet parsing rejects a duplicate key, with no private data on stderr',()=>{
  const cli=fileURLToPath(new URL('../scripts/transfer.mjs',import.meta.url));
  const file=fileURLToPath(new URL('../samples/relay.json',import.meta.url));
  const res=spawnSync(process.execPath,[cli,'receive',file,'-'],{
    input:'{"report":"private record","rep\\u006frt":null}',encoding:'utf8',timeout:15000
  });
  assert.equal(res.status,1);
  assert.equal(res.stdout,'');
  assert.doesNotMatch(res.stderr,/private record|elm|T17|T22|T29/);
  assert.match(res.stderr,/Handoff failed/);
});
