import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixture as accountFixture,who} from './support/appointment-fixture.mjs';
import {d1AiUsageLimits,AI_USAGE_POLICY} from '../src/features/ai/usage-limits.mjs';
async function fixture(t,overrides={}){
 const f=await accountFixture(t);f.sqlite.exec(fs.readFileSync(new URL('../migrations/0021_ai_usage_limits.sql',import.meta.url),'utf8'));
 let clock=Date.parse('2026-12-16T12:00:00Z'),risk=true;
 const settings={accounts:f.accounts,verifyRisk:async()=>risk,now:()=>clock,policy:{...AI_USAGE_POLICY,...overrides}};
 return {...f,limits:d1AiUsageLimits(f.database,settings),restart:()=>d1AiUsageLimits(f.database,settings),advance:ms=>clock+=ms,setClock:value=>clock=Date.parse(value),denyRisk:()=>risk=false};
}
const input=(extra={})=>({identity:who('patient'),requestId:crypto.randomUUID(),providerPayload:{model:'synthetic',message:'Synthetic public product request'},request:new Request('https://api.example.invalid/v1/ai'),...extra});
async function finish(f,i,r,uncertain=false){await f.limits.finish({identity:i.identity,request:i.request,requestId:i.requestId,leaseToken:r.leaseToken,uncertain});}
test('changing IP, VPN-like headers or sessions does not reset account burst usage',async t=>{
 const f=await fixture(t,{burstRequests:2});
 for(const ip of ['192.0.2.1','198.51.100.2']){const i=input({request:new Request('https://api.example.invalid/v1/ai',{headers:{'cf-connecting-ip':ip,'x-forwarded-for':ip,'user-agent':'synthetic-'+ip}})}),r=await f.limits.reserve(i);await finish(f,i,r);}
 await assert.rejects(f.restart().reserve(input({request:new Request('https://api.example.invalid/v1/ai',{headers:{'cf-connecting-ip':'203.0.113.3'}})})),e=>e.code==='ai_usage_limited'&&e.retryAfterSeconds===600);
});
test('parallel requests cannot reserve two concurrent account slots',async t=>{
 const f=await fixture(t),attempts=await Promise.allSettled([f.limits.reserve(input()),f.limits.reserve(input())]);
 assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);assert.equal(attempts.find(a=>a.status==='rejected').reason.code,'ai_usage_limited');
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_reservations').get().n,1);
});
test('idempotent replays do not reserve twice or authorize provider dispatch',async t=>{
 const f=await fixture(t),i=input(),a=await f.limits.reserve(i),b=await f.restart().reserve(i);assert.equal(b.replay,true);assert.equal(a.leaseToken,b.leaseToken);assert.equal(b.dispatchAuthorized,false);
 await assert.rejects(f.limits.reserve({...i,providerPayload:{message:'changed'}}),{code:'ai_request_conflict'});
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_reservations').get().n,1);
});
test('a different verified user has a separate account allowance',async t=>{
 const f=await fixture(t);await f.limits.reserve(input());assert.equal((await f.limits.reserve(input({identity:who('second')}))).replay,false);
});
test('uncertain outcomes retain spend and their concurrency lease',async t=>{
 const f=await fixture(t,{dailyRequests:1}),i=input(),r=await f.limits.reserve(i);await finish(f,i,r,true);
 f.advance(AI_USAGE_POLICY.leaseMs+1);await assert.rejects(f.limits.reserve(input()),{code:'ai_usage_limited'});
 assert.equal(f.sqlite.prepare('SELECT state FROM ai_usage_reservations').get().state,'uncertain');
});
test('successful and failed attempts are not refunded by finishing or restarting',async t=>{
 const f=await fixture(t,{dailyRequests:1}),i=input(),r=await f.limits.reserve(i);await finish(f,i,r);
 await assert.rejects(f.restart().reserve(input()),{code:'ai_usage_limited'});
 await assert.rejects(f.limits.finish({identity:i.identity,request:i.request,requestId:i.requestId,leaseToken:r.leaseToken}),{code:'ai_usage_reservation_changed'});
});
test('token budget limits the actual bounded outbound payload, independently of request count',async t=>{
 const f=await fixture(t,{dailyReservedTokens:3000,maxReservedTokens:2000}),i=input(),r=await f.limits.reserve(i);await finish(f,i,r);
 const j=input(),s=await f.limits.reserve(j);await finish(f,j,s);
 await assert.rejects(f.limits.reserve(input()),{code:'ai_usage_limited'});
 await assert.rejects(f.limits.reserve(input({providerPayload:{message:'x'.repeat(9000)}})),{code:'ai_request_budget_exceeded'});
});
test('email verification and server risk decisions cannot be overridden by request data',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.limits.reserve(input({identity:{...who('patient'),emailVerified:false}})),{code:'verified_account_required'});
 f.denyRisk();await assert.rejects(f.limits.reserve(input({providerPayload:{appVerified:true,risk:'safe'}})),{code:'ai_client_verification_required'});
 assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_reservations').get().n,0);
});
test('expired reservations cannot be reused or completed with an old lease',async t=>{
 const f=await fixture(t),i=input(),r=await f.limits.reserve(i);f.advance(AI_USAGE_POLICY.leaseMs+1);
 assert.equal((await f.limits.reserve(i)).state,'expired');
 await assert.rejects(f.limits.finish({identity:i.identity,request:i.request,requestId:i.requestId,leaseToken:r.leaseToken}),{code:'ai_usage_reservation_changed'});
 assert.equal((await f.limits.reserve(input())).replay,false);
});
test('daily limits reset at Cairo midnight, not UTC midnight',async t=>{
 const f=await fixture(t,{dailyRequests:1});f.setClock('2026-12-16T21:59:59Z');const i=input(),r=await f.limits.reserve(i);await finish(f,i,r);
 f.advance(2000);const j=input(),s=await f.limits.reserve(j);await finish(f,j,s);
 f.setClock('2026-12-17T00:00:01Z');await assert.rejects(f.limits.reserve(input()),{code:'ai_usage_limited'});
 assert.deepEqual(f.sqlite.prepare('SELECT DISTINCT budget_day FROM ai_usage_reservations ORDER BY budget_day').all().map(r=>r.budget_day),['2026-12-16','2026-12-17']);
});
test('ledger contains no network fingerprint or raw prompt; retention pruning is bounded',async t=>{
 const f=await fixture(t),i=input(),r=await f.limits.reserve(i);await finish(f,i,r);
 const row=f.sqlite.prepare('SELECT * FROM ai_usage_reservations').get(),serialized=JSON.stringify(row);
 assert.equal(serialized.includes('Synthetic public product request'),false);assert.equal(serialized.includes('user-agent'),false);assert.match(row.fingerprint,/^[a-f0-9]{64}$/);
 f.advance(AI_USAGE_POLICY.retentionMs+1);await f.limits.prune();assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_reservations').get().n,0);
});
