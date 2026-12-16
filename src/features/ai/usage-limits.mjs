import {Temporal} from '@js-temporal/polyfill';
import {ApiFailure} from '../../errors.mjs';
import {aiDigest} from './plan-review.mjs';
export const AI_USAGE_POLICY=Object.freeze({burstRequests:5,burstWindowMs:600000,dailyRequests:20,dailyReservedTokens:65536,maxReservedTokens:8192,maxOutputTokens:1024,leaseMs:90000,retentionMs:30*86400000});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const fail=(code,status)=>{throw new ApiFailure(code,status);};
function calendar(stamp){const local=Temporal.Instant.fromEpochMilliseconds(stamp).toZonedDateTimeISO('Africa/Cairo');return {day:local.toPlainDate().toString(),nextDay:Number(local.add({days:1}).startOfDay().epochMilliseconds)};}
/** Internal transport boundary. Call only after bearer/liveness verification.
 * verifyRisk must validate server/app signals, never trust client risk flags.
 * providerPayload is the actual bounded serialized request, without headers/keys.
 * Its byte length conservatively reserves text tokens plus fixed output budget.
 * The transport must enforce maxOutputTokens and its own shorter timeout.
 * No dispatch authority: d1AiTurns.claim still allows only one provider call.
 */
export function d1AiUsageLimits(database,{accounts,verifyRisk,now=Date.now,policy=AI_USAGE_POLICY}={}){
 if(typeof accounts?.getAccount!=='function'||typeof verifyRisk!=='function')throw Error('ai_usage_guard_required');
 const limits=Object.freeze({...policy});
 for(const key of Object.keys(AI_USAGE_POLICY))if(!Number.isSafeInteger(limits[key])||limits[key]<1)throw Error('invalid_ai_usage_policy');
 if(limits.maxReservedTokens>limits.dailyReservedTokens||limits.maxOutputTokens+256>=limits.maxReservedTokens||limits.leaseMs>600000)throw Error('invalid_ai_usage_policy');
 async function account(identity,request){
  if(!identity?.uid||identity.emailVerified!==true)fail('verified_account_required',403);
  if(await verifyRisk(identity,request)!==true)fail('ai_client_verification_required',403);
  const result=await accounts.getAccount(identity);
  if(!Number.isSafeInteger(result?.user?.id)||result.user.id<1)fail('verified_account_required',403);
  return result.user.id;
 }
 const publicReservation=(row,replay,stamp)=>({requestId:row.request_id,replay,dispatchAuthorized:false,state:row.state==='reserved'&&row.lease_until<=stamp?'expired':row.state,leaseToken:row.lease_token,leaseUntil:row.lease_until,reservedTokens:row.reserved_tokens,maxOutputTokens:limits.maxOutputTokens});
 return {
  async reserve({identity,request,requestId,providerPayload}){
   if(typeof requestId!=='string'||!uuid.test(requestId))fail('invalid_ai_usage_request',400);
   const accountId=await account(identity,request),stamp=now(),{day,nextDay}=calendar(stamp);
   let raw;try{raw=JSON.stringify(providerPayload);}catch{fail('invalid_ai_usage_request',400);}
   if(typeof raw!=='string')fail('invalid_ai_usage_request',400);
   const reservedTokens=new TextEncoder().encode(raw).length+limits.maxOutputTokens+256;
   if(reservedTokens>limits.maxReservedTokens)fail('ai_request_budget_exceeded',413);
   const fingerprint=await aiDigest(providerPayload);
   const existing=await database.prepare('SELECT * FROM ai_usage_reservations WHERE account_id=? AND request_id=?').bind(accountId,requestId).first();
   if(existing){if(existing.fingerprint!==fingerprint)fail('ai_request_conflict',409);return publicReservation(existing,true,stamp);}
   // A single conditional INSERT is serialized by SQLite/D1. Parallel callers
   // cannot both observe an unused concurrency slot and overspend the quota.
   const inserted=await database.prepare(`INSERT INTO ai_usage_reservations(account_id,request_id,fingerprint,reserved_tokens,budget_day,created_at,lease_until,lease_token,state)
    SELECT ?,?,?,?,?,?,?,?,'reserved' WHERE
    (SELECT COUNT(*) FROM ai_usage_reservations WHERE account_id=? AND created_at>?)<? AND
    (SELECT COUNT(*) FROM ai_usage_reservations WHERE account_id=? AND budget_day=?)<? AND
    (SELECT COALESCE(SUM(reserved_tokens),0) FROM ai_usage_reservations WHERE account_id=? AND budget_day=?)+?<=? AND
    NOT EXISTS(SELECT 1 FROM ai_usage_reservations WHERE account_id=? AND state IN ('reserved','uncertain') AND lease_until>?)
    ON CONFLICT(account_id,request_id) DO NOTHING`).bind(accountId,requestId,fingerprint,reservedTokens,day,stamp,stamp+limits.leaseMs,crypto.randomUUID(),accountId,stamp-limits.burstWindowMs,limits.burstRequests,accountId,day,limits.dailyRequests,accountId,day,reservedTokens,limits.dailyReservedTokens,accountId,stamp).run();
   const row=await database.prepare('SELECT * FROM ai_usage_reservations WHERE account_id=? AND request_id=?').bind(accountId,requestId).first();
   if(row){if(row.fingerprint!==fingerprint)fail('ai_request_conflict',409);return publicReservation(row,inserted.meta.changes!==1,stamp);}
   const stats=await database.prepare(`SELECT COUNT(*) AS day_count,COALESCE(SUM(reserved_tokens),0) AS tokens FROM ai_usage_reservations WHERE account_id=? AND budget_day=?`).bind(accountId,day).first();
   const active=await database.prepare("SELECT MAX(lease_until) AS until_at FROM ai_usage_reservations WHERE account_id=? AND state IN ('reserved','uncertain') AND lease_until>?").bind(accountId,stamp).first();
   const burst=await database.prepare('SELECT COUNT(*) AS n,MIN(created_at) AS first_at FROM ai_usage_reservations WHERE account_id=? AND created_at>?').bind(accountId,stamp-limits.burstWindowMs).first();
   const daily=stats.day_count>=limits.dailyRequests||stats.tokens+reservedTokens>limits.dailyReservedTokens;
   const until=daily?nextDay:Math.max(active?.until_at||stamp,burst.n>=limits.burstRequests?burst.first_at+limits.burstWindowMs:stamp);
   const error=new ApiFailure('ai_usage_limited',429);error.retryAfterSeconds=Math.max(1,Math.ceil((until-stamp)/1000));throw error;
  },
  async finish({identity,request,requestId,leaseToken,uncertain=false}){
   if(!uuid.test(requestId)||!uuid.test(leaseToken)||typeof uncertain!=='boolean')fail('invalid_ai_usage_request',400);
   const id=await account(identity,request);
   const changed=await database.prepare("UPDATE ai_usage_reservations SET state=? WHERE account_id=? AND request_id=? AND lease_token=? AND state='reserved' AND lease_until>?").bind(uncertain?'uncertain':'finished',id,requestId,leaseToken,now()).run();
   if(changed.meta.changes!==1)fail('ai_usage_reservation_changed',409);
   // Request and full conservative token reservations remain charged on success,
   // failure and uncertainty. There is no retry refund or fallback allowance.
  },
  async prune(){return database.prepare('DELETE FROM ai_usage_reservations WHERE created_at<?').bind(now()-limits.retentionMs).run();},
 };
}
