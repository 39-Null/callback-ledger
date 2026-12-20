import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,workspace,digest,read,save,queries} from './tools.mjs';

const {home,run,cli,search} = workspace();
const dir=path.join(root,'rebuild');
const cache=path.join(home,'.knolo','box');
const config=path.join(home,'box.json');
const mount=path.join(home,'consumer.json');
const exported=path.join(home,'export');
const audit=path.join(home,'audit');
const src=path.join(home,'skills');
for (const p of [dir,exported,audit,src,path.join(home,'managed')]) mkdirSync(p,{recursive:true});
for (const rule of Object.keys(queries)) {
  mkdirSync(path.join(src,rule));
  copyFileSync(path.join(root,'skills',rule,'SKILL.md'),path.join(src,rule,'SKILL.md'));
}

run('box','init','--config',config,'--skills',src,'--managed-skills',path.join(home,'managed'),
    '--agent','publisher','--tolerant');
run('box','build','--config',config);
const scopes=read(path.join(cache,'pins.json')).scopes;
assert.deepEqual(Object.keys(scopes),['skills']);
const {sha256,stateRoot}=scopes.skills;
run('box','export','--config',config,'--out',exported,'--license','Apache-2.0');
const image=path.join(dir,'skills.v5');
const policy=path.join(dir,'policy.json');
copyFileSync(path.join(exported,'skills.v5'),image);
copyFileSync(path.join(cache,'policy.json'),policy);
assert.equal(digest(readFileSync(image)),sha256);
cli('verify',image);
cli('mount','add','sha256:'+sha256,'--path',image,'--policy',policy,
    '--config',mount,'--id','skills','--agent','receiver','--audit-dir',audit);
const results=await search(mount);
const manifest={sha256,stateRoot,license:'Apache-2.0',cards:{}};
for (const [name,query] of Object.entries(queries)) {
  const item=results[name];
  const receiptId=item.hits[0].receiptId;
  assert.ok(receiptId,JSON.stringify(item));
  const receipt=path.join(dir,name+'.receipt.json');
  cli('receipt','export',receiptId,'--config',mount,'--redact','--out',receipt);
  const verify=cli('receipt','verify',receipt,'--pack',image);
  const cite=cli('receipt','cite',receipt,'--pack',image);
  writeFileSync(path.join(dir,name+'.verify.json'),verify+'\n');
  writeFileSync(path.join(dir,name+'.cite.json'),cite+'\n');
  manifest.cards[name]={query,receiptId,sha256:digest(readFileSync(receipt))};
  console.log(name,receiptId);
}
save(path.join(dir,'manifest.json'),manifest);
console.log(sha256,stateRoot);
