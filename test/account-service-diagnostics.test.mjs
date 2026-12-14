import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/app.mjs';
import {ApiFailure} from '../src/errors.mjs';
const identity={uid:'synthetic',email:'qa@example.invalid',emailVerified:true};
const secret='sensitive-error-do-not-expose';
for(const stage of ['request_limit','identity','write_limit','account'])test('503 safe stage '+stage,async()=>{
 const app=createApp({verifyIdentity:async()=>{if(stage==='identity')throw new ApiFailure('temporarily_unavailable',503);return identity;},accountLimiter:async(_r,phase)=>{if(stage===phase+'_limit')throw Error(secret);return true;},accounts:{createSession:async()=>{throw Error(secret);}}});
 const response=await app(new Request('https://api.bookwell.aladdinpop.com/v1/session',{method:'POST',headers:{authorization:'Bearer synthetic', 'content-type':'application/json'},body:'{}'}));
 assert.equal(response.status,503);assert.equal(response.headers.get('x-bookwell-service-stage'),stage);assert.match(response.headers.get('cache-control'),/no-store/);const text=await response.text();assert.equal(JSON.parse(text).code,'temporarily_unavailable');assert.ok(!text.includes(secret));assert.ok(!JSON.stringify([...response.headers]).includes(secret));
});
test('successful and rejected authentication have no service stage',async()=>{
 for(const verifyIdentity of [async()=>identity,async()=>{throw Error(secret);}]){
 const response=await createApp({verifyIdentity,accounts:{getAccount:async()=>({})}})(new Request('https://api.bookwell.aladdinpop.com/v1/me',{headers:{authorization:'Bearer synthetic'}}));
 assert.ok([200,401].includes(response.status));assert.equal(response.headers.get('x-bookwell-service-stage'),null);
 }
});
