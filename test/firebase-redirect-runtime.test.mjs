import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';import {execFileSync} from 'node:child_process';import {Miniflare} from 'miniflare';
test('actual workerd rejects the missing redirect flag and verifies the configured fail-closed request',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'bookwell-firebase-runtime-'));let mf;
 try{
  const production=JSON.parse(await readFile('wrangler.json','utf8'));
  const config=join(dir,'wrangler.json');await writeFile(config,JSON.stringify({name:'firebase-redirect-runtime',main:resolve('test/support/firebase-redirect-runtime-worker.mjs'),compatibility_date:production.compatibility_date,compatibility_flags:production.compatibility_flags}));
  execFileSync(process.execPath,['node_modules/wrangler/bin/wrangler.js','deploy','--dry-run','--config',config,'--outdir',join(dir,'build')],{stdio:'pipe',env:{...process.env,WRANGLER_SEND_METRICS:'false'},timeout:45000});
  const script=await readFile(join(dir,'build','firebase-redirect-runtime-worker.js'),'utf8');
  for(const [flags,expected]of [[[],503],[production.compatibility_flags,200]]){
   mf=new Miniflare({workers:[{config:{name:'firebase-runtime',compatibilityDate:production.compatibility_date,compatibilityFlags:flags,manifest:{mainModule:'index.mjs',modules:{'index.mjs':{type:'esm',contents:script}}}}}]});
   const response=await mf.dispatchFetch('https://runtime.invalid/');assert.equal(response.status,expected);assert.deepEqual(await response.json(),{verified:expected===200,externalRequests:0});await mf.dispose();mf=undefined;
  }
 }finally{await mf?.dispose();await rm(dir,{recursive:true,force:true});}
});
