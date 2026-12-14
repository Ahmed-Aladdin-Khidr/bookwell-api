import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import worker from '../src/worker.mjs';

test('production account wiring rejects malformed identities before D1 and retains the separate admin gate', async()=>{
 const config=JSON.parse(fs.readFileSync(new URL('../wrangler.json',import.meta.url)));
 let reads=0,limited=0;
 const env={...config.vars,
  DB:{prepare:()=>{reads++;throw Error('identity_must_be_verified_before_storage');}},
  PRIVATE_REQUEST_RATE_LIMITER:{limit:async()=>{limited++;return{success:true};}},
  ACCOUNT_WRITE_RATE_LIMITER:{limit:async()=>{throw Error('invalid_identity_must_not_reach_write_bucket');}},
 };
 assert.equal(env.ACCOUNT_API_ENABLED,'true');
 for(const [method,path]of [['POST','/session'],['GET','/me'],['POST','/appointments']]){
  const response=await worker.fetch(new Request('https://api.bookwell.aladdinpop.com/v1'+path,{method,headers:{authorization:'Bearer synthetic-invalid-token','cf-connecting-ip':'192.0.2.5',origin:'https://app.bookwell.aladdinpop.com'}}),env);
  assert.equal(response.status,401);
  assert.equal((await response.json()).code,'sign_in_required');
  assert.equal(response.headers.get('access-control-allow-origin'),'https://app.bookwell.aladdinpop.com');
  assert.match(response.headers.get('cache-control'),/no-store/);
 }
 const admin=await worker.fetch(new Request('https://api.bookwell.aladdinpop.com/v1/platform/access',{headers:{authorization:'Bearer synthetic-invalid-token','cf-connecting-ip':'192.0.2.5'}}),env);
 assert.equal(admin.status,503);
 assert.equal(reads,0);assert.equal(limited,3);
});
