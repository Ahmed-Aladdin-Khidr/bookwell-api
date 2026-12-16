import {Temporal} from '@js-temporal/polyfill';
import {ApiFailure} from '../../errors.mjs';
const day=(now,zone)=>Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate().toString();
/** Shared key budget: outreach must use this service before public activation.
 * Reservations remain charged, including abandoned/uncertain attempts.
 * No prompts, account identity or generated responses are stored here. */
export function d1ProviderBudget(database,{now=Date.now}={}){
 return {
  async available({provider,limits}){
   if(!['groq','gemini'].includes(provider))return false;
   let rpm=10,rpd=500,tpm=100000;
   if(provider==='gemini'){
    if(!limits||['requests_per_minute','requests_per_day','tokens_per_minute'].some(k=>!Number.isSafeInteger(limits[k])||limits[k]<1)||limits.reset_timezone!=='America/Los_Angeles')return false;
    rpm=Math.min(15,limits.requests_per_minute);rpd=Math.min(500,limits.requests_per_day);tpm=Math.min(250000,limits.tokens_per_minute);
   }
   const stamp=now(),budgetDay=day(stamp,'Africa/Cairo'),providerDay=day(stamp,'America/Los_Angeles');
   const counts=await database.prepare(`SELECT
    (SELECT COUNT(DISTINCT logical_task) FROM ai_provider_reservations WHERE budget_day=?) tasks,
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE budget_day=?) attempts,
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE provider=? AND provider_day=?) daily,
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE provider=? AND created_at>?) minute,
    (SELECT COALESCE(SUM(reserved_tokens),0) FROM ai_provider_reservations WHERE provider=? AND created_at>?) tokens`).bind(budgetDay,budgetDay,provider,providerDay,provider,stamp-60000,provider,stamp-60000).first();
   return counts.tasks<40&&counts.attempts<80&&counts.daily<rpd&&counts.minute<rpm&&counts.tokens+9600<=tpm;
  },
  async reserve({taskId,logicalTask=taskId,route,provider,limits}){
   if(typeof logicalTask!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(logicalTask)||typeof taskId!=='string'||!/^[a-zA-Z0-9_-]{16,100}$/.test(taskId)||!['groq','gemini'].includes(provider)||typeof route!=='string'||route.length>100)throw new ApiFailure('invalid_provider_budget',400);
   const stamp=now(),budgetDay=day(stamp,'Africa/Cairo'),providerDay=day(stamp,'America/Los_Angeles');
   const existing=await database.prepare('SELECT * FROM ai_provider_reservations WHERE task_id=?').bind(taskId).first();
   if(existing)return existing.route===route&&existing.state==='reserved'?existing.lease:null;
   let rpm=10,rpd=500,tpm=100000;
   if(provider==='gemini'){
    if(!limits||['requests_per_minute','requests_per_day','tokens_per_minute'].some(k=>!Number.isSafeInteger(limits[k])||limits[k]<1)||limits.reset_timezone!=='America/Los_Angeles')return null;
    rpm=Math.min(15,limits.requests_per_minute);rpd=Math.min(500,limits.requests_per_day);tpm=Math.min(250000,limits.tokens_per_minute);
   }
   const lease=crypto.randomUUID();
   const inserted=await database.prepare(`INSERT INTO ai_provider_reservations(task_id,logical_task,route,provider,budget_day,provider_day,created_at,lease,state)
    SELECT ?,?,?,?,?,?,?,?,'reserved' WHERE
    (SELECT COUNT(DISTINCT logical_task) FROM ai_provider_reservations WHERE budget_day=? AND logical_task<>?)<40 AND
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE budget_day=?)<80 AND
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE provider=? AND provider_day=?)<? AND
    (SELECT COUNT(*) FROM ai_provider_reservations WHERE provider=? AND created_at>?)<? AND
    (SELECT COALESCE(SUM(reserved_tokens),0) FROM ai_provider_reservations WHERE provider=? AND created_at>?)+9600<=?
    ON CONFLICT(task_id) DO NOTHING`).bind(taskId,logicalTask,route,provider,budgetDay,providerDay,stamp,lease,budgetDay,logicalTask,budgetDay,provider,providerDay,rpd,provider,stamp-60000,rpm,provider,stamp-60000,tpm).run();
   if(inserted.meta.changes===1)return lease;
   const concurrent=await database.prepare('SELECT route,lease,state FROM ai_provider_reservations WHERE task_id=?').bind(taskId).first();return concurrent?.route===route&&concurrent.state==='reserved'?concurrent.lease:null;
  },
  async finish({lease,state}){
   if(!['finished','failed','uncertain'].includes(state))throw new ApiFailure('invalid_provider_budget',400);
   const changed=await database.prepare("UPDATE ai_provider_reservations SET state=? WHERE lease=? AND state='reserved'").bind(state,lease).run();if(changed.meta.changes!==1)throw new ApiFailure('provider_budget_changed',409);
  },
  async prune(){return database.prepare('DELETE FROM ai_provider_reservations WHERE created_at<?').bind(now()-30*86400000).run();},
 };
}
