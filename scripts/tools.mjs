import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

export const root = fileURLToPath(new URL('../',import.meta.url));
export const read = p => JSON.parse(readFileSync(p,'utf8'));
export const save = (p,x) => writeFileSync(p, JSON.stringify(x,null,2)+'\n');
export const digest = x => createHash('sha256').update(x).digest('hex');
export const queries = {
  retry: 'duplicate delivery', collision:'identity collision',
  missing: 'orphan refund', currency: 'mixed currency', overdraw:'overdraw partial',
  post:'bookable snapshot'
};

export function workspace() {
  const folder = path.join(root,'.tmp');
  mkdirSync(folder,{recursive:true});
  const home = mkdtempSync(path.join(folder,'job-'));
  const env = {HOME:home,USERPROFILE:home,GROK_HOME:path.join(home,'grok'),
               SystemRoot: process.env.SystemRoot, PATH:process.env.PATH, TEMP:home,TMP:home};
  const binary = name => path.join(root,'node_modules/@knolo',name,'bin',
                          name==='cli'?'knolo.mjs':'knolo-'+name+'.mjs');
  const run = (tool,...args) => {
    const res=spawnSync(process.execPath,[binary(tool),...args],{
      env,cwd:home,encoding:'utf8',timeout:30000,windowsHide:true
    });
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error([tool,...args].join(' ')+'\n'+res.stderr+res.stdout);
    return res.stdout.trim();
  };
  const cli=(...args)=>run('cli',...args);
  async function search(config,names=Object.keys(queries)) {
    const proc = spawn(process.execPath,[binary('mcp'),'--config',config],{
      env,cwd:home,windowsHide:true,stdio:['pipe','pipe','inherit']
    });
    const watchdog = setTimeout(()=>proc.kill(),30000);
    const stream = createInterface({input:proc.stdout,crlfDelay:Infinity});
    const messages = stream[Symbol.asyncIterator]();
    const write = request=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...request})+'\n');
    let count=0;
    async function call(method,params) {
      const id=++count;
      write({method,id,params});
      for (;;) {
        const {done,value}=await messages.next();
        if (done) throw new Error('MCP closed before replying');
        const msg=JSON.parse(value);
        if (msg.id!==id) continue;
        if (msg.error || msg.result.isError) throw new Error(value);
        return msg.result;
      }
    }
    try {
      await call('initialize',{protocolVersion:'2025-11-25',capabilities:{},
                  clientInfo:{name:'callback-ledger',version:'1.0.0'}});
      write({method:'notifications/initialized'});
      const results={};
      for (const rule of names) {
        assert.ok(Object.hasOwn(queries,rule));
        const query=queries[rule];
        const answer=await call('tools/call',{name:'knolo_search',arguments:{query,limit:1}});
        const record=answer.structuredContent || JSON.parse(answer.content[0].text);
        assert.ok(JSON.stringify(record).includes('skills/'+rule+'/SKILL.md') ||
                  JSON.stringify(record).includes(rule+'/SKILL.md'), JSON.stringify(record));
        results[rule]=record;
      }
      return results;
    } finally {
      proc.stdin.end();
      stream.close();
      clearTimeout(watchdog);
      proc.kill();
    }
  }
  return {home,run,cli,search};
}
