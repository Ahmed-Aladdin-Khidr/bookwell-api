import {ApiFailure} from '../../errors.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest=/^[a-f0-9]{64}$/;
function json(value,max){
 let raw;try{raw=JSON.stringify(value);}catch{throw new ApiFailure('invalid_ai_turn',400);}
 if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>max)throw new ApiFailure('invalid_ai_turn',400);
 return raw;
}
function actor(accountId){if(!Number.isSafeInteger(accountId)||accountId<1)throw new ApiFailure('account_required',403);}
function token(value){if(typeof value!=='string'||!uuid.test(value))throw new ApiFailure('invalid_ai_turn',400);}
const publicState=row=>({id:row.id,state:row.state,expiresAt:row.expires_at,...(row.state==='completed'?{result:JSON.parse(row.result_json)}:{}),...(row.state==='held'?{code:row.hold_code}:{})});

/** Internal store only. HTTP callers must resolve accountId through current
 * authenticated/liveness-checked account services, never a client body field.
 * No provider request is automatically retried after its single claim is taken.
 */
export function d1AiTurns(database,{now=Date.now,ttlMs=600000,authorizeAccess}={}){
 if(typeof authorizeAccess!=='function')throw new Error('ai_authorizer_required');
 if(!Number.isSafeInteger(ttlMs)||ttlMs<1000||ttlMs>600000)throw new Error('invalid_ai_retention');
 async function access(accountId,scope){
  if(!scope||!['public','clinic'].includes(scope.kind)||Object.keys(scope).some(k=>!['kind','clinicId'].includes(k))||(scope.kind==='clinic'&&(!Number.isSafeInteger(scope.clinicId)||scope.clinicId<1))||(scope.kind==='public'&&Object.hasOwn(scope,'clinicId')))throw new ApiFailure('invalid_ai_scope',400);
  if(await authorizeAccess(accountId,structuredClone(scope))!==true)throw new ApiFailure('ai_turn_not_found',404);
 }
 async function row(accountId,id){
  actor(accountId);token(id);
  let value=await database.prepare('SELECT * FROM ai_turns WHERE id=? AND account_id=?').bind(id,accountId).first();
  if(!value)throw new ApiFailure('ai_turn_not_found',404);
  await access(accountId,JSON.parse(value.access_scope_json));
  if(value.expires_at<=now()){
   await database.prepare("UPDATE ai_turns SET state='expired',envelope_json='{}',context_json='{}',result_json=NULL,claim_token=NULL,hold_code=NULL WHERE id=? AND account_id=? AND expires_at<=?").bind(id,accountId,now()).run();
   value={...value,state:'expired',envelope_json:'{}',context_json:'{}',result_json:null,claim_token:null,hold_code:null};
  }
  return value;
 }
 return {
  async reserve({accountId,requestId,fingerprint,envelope,context,accessScope}){
   actor(accountId);token(requestId);if(!digest.test(fingerprint))throw new ApiFailure('invalid_ai_turn',400);
   await access(accountId,accessScope);
   const message=json(envelope,16384),scope=json(context,32768),id=crypto.randomUUID(),stamp=now();
   const accessJson=json(accessScope,1024);
   await database.prepare("INSERT INTO ai_turns(id,account_id,request_id,fingerprint,envelope_json,context_json,access_scope_json,state,created_at,expires_at)VALUES(?,?,?,?,?,?,?,'awaiting_provider',?,?) ON CONFLICT(account_id,request_id) DO NOTHING").bind(id,accountId,requestId,fingerprint,message,scope,accessJson,stamp,stamp+ttlMs).run();
   const saved=await database.prepare('SELECT id,fingerprint,access_scope_json FROM ai_turns WHERE account_id=? AND request_id=?').bind(accountId,requestId).first();
   if(!saved||saved.fingerprint!==fingerprint||saved.access_scope_json!==accessJson)throw new ApiFailure('ai_request_conflict',409);
   return publicState(await row(accountId,saved.id));
  },
  async byRequest(accountId,requestId,fingerprint){
   actor(accountId);token(requestId);
   const saved=await database.prepare('SELECT id,fingerprint FROM ai_turns WHERE account_id=? AND request_id=?').bind(accountId,requestId).first();
   if(!saved)return null;if(saved.fingerprint!==fingerprint)throw new ApiFailure('ai_request_conflict',409);
   return publicState(await row(accountId,saved.id));
  },
  async get(accountId,id){return publicState(await row(accountId,id));},
  async readInput(accountId,id){
   const saved=await row(accountId,id);
   if(!['awaiting_provider','running'].includes(saved.state))throw new ApiFailure('ai_input_unavailable',409);
   return {envelope:JSON.parse(saved.envelope_json),context:JSON.parse(saved.context_json),expiresAt:saved.expires_at};
  },
  async claim(accountId,id,claimToken){
   actor(accountId);token(id);token(claimToken);
   await row(accountId,id);
   const updated=await database.prepare("UPDATE ai_turns SET state='running',claim_token=? WHERE id=? AND account_id=? AND state='awaiting_provider' AND expires_at>?").bind(claimToken,id,accountId,now()).run();
   if(updated.meta.changes!==1)throw new ApiFailure('ai_turn_not_claimable',409);
   const saved=await row(accountId,id);
   return {id:saved.id,envelope:JSON.parse(saved.envelope_json),context:JSON.parse(saved.context_json),expiresAt:saved.expires_at};
  },
  async complete(accountId,id,claimToken,result){
   actor(accountId);token(id);token(claimToken);const raw=json(result,32768);
   await row(accountId,id);
   const changed=await database.prepare("UPDATE ai_turns SET state='completed',result_json=?,envelope_json='{}',context_json='{}',claim_token=NULL WHERE id=? AND account_id=? AND state='running' AND claim_token=? AND expires_at>?").bind(raw,id,accountId,claimToken,now()).run();
   if(changed.meta.changes!==1)throw new ApiFailure('ai_turn_changed',409);
   return publicState(await row(accountId,id));
  },
  async hold(accountId,id,claimToken,code){
   actor(accountId);token(id);token(claimToken);
   await row(accountId,id);
   if(!['provider_unavailable','provider_result_uncertain','invalid_provider_response','context_changed','disclosure_changed','retrieval_unavailable'].includes(code))throw new ApiFailure('invalid_ai_turn',400);
   const changed=await database.prepare("UPDATE ai_turns SET state='held',hold_code=?,envelope_json='{}',context_json='{}',claim_token=NULL WHERE id=? AND account_id=? AND state='running' AND claim_token=? AND expires_at>?").bind(code,id,accountId,claimToken,now()).run();
   if(changed.meta.changes!==1)throw new ApiFailure('ai_turn_changed',409);
   return publicState(await row(accountId,id));
  },
  async prune(){return database.prepare('DELETE FROM ai_turns WHERE expires_at<=?').bind(now()).run();},
 };
}
