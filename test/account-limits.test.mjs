import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/app.mjs';
import {cloudflareAccountLimiter,accountBindingsReady} from '../src/features/auth/request-limits.mjs';
const identity={uid:'synthetic-private-user',emailVerified:true};
const request=(method='GET',path='/me')=>new Request('https://api.example.invalid/v1'+path,{method,headers:{authorization:'Bearer synthetic','content-type':'application/json'},...(method==='PATCH'?{body:'private-unparsed-input'}:{})});
test('edge request rejection precedes Firebase and database work',async()=>{
 let calls=0;const handle=createApp({accounts:{getAccount:async()=>calls++},verifyIdentity:async()=>{calls++;return identity;},accountLimiter:async()=>false});
 const response=await handle(request());assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'60');assert.equal(calls,0);
});
test('write rejection follows verified identity but precedes body parsing and mutation',async()=>{
 let writes=0;const phases=[];const handle=createApp({accounts:{updateProfile:async()=>writes++},verifyIdentity:async()=>identity,accountLimiter:async(_r,phase,user)=>{phases.push(phase);if(phase==='write')assert.equal(user,identity);return phase==='request';}});
 const response=await handle(request('PATCH'));assert.equal(response.status,429);assert.deepEqual(phases,['request','write']);assert.equal(writes,0);
});
test('private reads use only the request bucket; public and disabled-account paths skip both',async()=>{
 const phases=[];const handle=createApp({accounts:{getAccount:async()=>({user:{},clinics:[]})},verifyIdentity:async()=>identity,accountLimiter:async(_r,phase)=>{phases.push(phase);return true;},directory:{list:async()=>({clinics:[],nextAfter:null})}});
 assert.equal((await handle(request())).status,200);assert.deepEqual(phases,['request']);phases.length=0;
 assert.equal((await handle(request('GET','/directory'))).status,200);assert.equal((await handle(request('GET','/health'))).status,200);assert.deepEqual(phases,[]);
 const disabled=createApp({accountLimiter:async()=>{throw Error('must not run');}});assert.equal((await disabled(request())).status,503);
});
test('limiter failures are503 and never reach account storage',async()=>{
 for(const failedPhase of ['request','write']){let writes=0;const handle=createApp({accounts:{updateProfile:async()=>writes++},verifyIdentity:async()=>identity,accountLimiter:async(_r,phase)=>{if(phase===failedPhase)throw Error('private limiter details');return true;}});const response=await handle(request('PATCH'));assert.equal(response.status,503);assert.equal(writes,0);assert.equal((await response.text()).includes('private limiter'),false);}
});
test('edge keys hash identity and Cloudflare IP without persisting or trusting forwarded IP',async()=>{
 const calls=[];const env={PRIVATE_REQUEST_RATE_LIMITER:{limit:async value=>{calls.push(value.key);return{success:true};}},ACCOUNT_WRITE_RATE_LIMITER:{limit:async value=>{calls.push(value.key);return{success:true};}}};
 assert.equal(accountBindingsReady(env),true);const limit=cloudflareAccountLimiter(env),r=new Request('https://api.example.invalid',{headers:{'cf-connecting-ip':'192.0.2.5'}});
 assert.equal(await limit(r,'request'),true);assert.equal(await limit(r,'write',identity),true);assert.match(calls[0],/^bookwell-api:ip:[a-f0-9]{64}$/);assert.match(calls[1],/^bookwell-api:uid:[a-f0-9]{64}$/);assert.ok(calls.every(key=>!key.includes(identity.uid)&&!key.includes('192.0.2.5')));
 assert.equal(await limit(new Request('https://api.example.invalid',{headers:{'x-forwarded-for':'192.0.2.5'}}),'request'),false);assert.equal(calls.length,2);assert.equal(await limit(r,'write',{}),false);
});
test('production account activation fails closed without both rate-limit bindings',async()=>{
 const{default:worker}=await import('../src/worker.mjs');assert.equal((await worker.fetch(request(),{ACCOUNT_API_ENABLED:'true',DB:{}})).status,503);
});
