// Synthetic-only adapter over the SAME durable turn store and proposal reviewer.
// No provider keys, network, domain effects or arbitrary filesystem tools.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {d1AiTurns} from '../src/features/ai/d1-turns.mjs';
import {aiDigest,createAiPlanReviewer} from '../src/features/ai/plan-review.mjs';
import validatePlan from '@aladdin/bookwell-contract/validators/ai-plan';
import validateRequest from '@aladdin/bookwell-contract/validators/ai-bridge-request';
import validateDisclosure from '@aladdin/bookwell-contract/validators/ai-provider-disclosure';
const repo=path.resolve(import.meta.dirname,'../../..'),root=path.resolve(process.argv[2]||'');
const permitted=path.join(repo,'private/bookwell-ai-session');
if(root!==permitted&&!root.startsWith(permitted+'/fixtures/'))throw Error('Exact protected Bookwell development directory required');
for(const p of [root,path.join(root,'policy.json')]){const s=await fs.lstat(p);if(s.isSymbolicLink()||(s.mode&0o077))throw Error('Protected nonsymlink input required');}
const policy=JSON.parse(await fs.readFile(path.join(root,'policy.json'),'utf8'));
if(policy.enabled!==true||policy.actor!=='Ahmed Aladdin'||policy.dataClass!=='synthetic'||policy.scope!=='bookwell-clinic-tools'||!Number.isSafeInteger(policy.revision))throw Error('Synthetic Bookwell MCP policy required');
let raw='';for await(const chunk of process.stdin){raw+=chunk;if(Buffer.byteLength(raw)>16384)throw Error('Bounded tool payload required');}
const input=JSON.parse(raw),dbPath=path.join(root,'turns.sqlite');
try{if((await fs.lstat(dbPath)).isSymbolicLink())throw Error('Protected database required');}catch(error){if(error.code!=='ENOENT')throw error;}
const db=new DatabaseSync(dbPath);await fs.chmod(dbPath,0o600);
db.exec('PRAGMA foreign_keys=ON;CREATE TABLE IF NOT EXISTS accounts(id INTEGER PRIMARY KEY);INSERT OR IGNORE INTO accounts(id)VALUES(1)');
if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ai_turns'").get())db.exec(await fs.readFile(new URL('../migrations/0020_ai_turns.sql',import.meta.url),'utf8'));
const database={prepare:sql=>({
 bind:(...values)=>({
  first:async()=>db.prepare(sql).get(...values)||null,
  run:async()=>({meta:{changes:Number(db.prepare(sql).run(...values).changes)}}),
 }),
})};
const store=d1AiTurns(database,{authorizeAccess:async(id,scope)=>id===1&&scope.kind==='public'});
let context={actorKey:'synthetic_bookwell_owner',revision:policy.revision,registryRevision:await aiDigest(await fs.readFile(new URL('../src/features/ai/plan-review.mjs',import.meta.url),'utf8')),allowedTools:['clarify','find_clinics','find_slots'],choices:[{kind:'clinic',ref:'clinic_ref_01'}]};
import {sessionDisclosure as disclosure} from '../src/features/ai/session-disclosure.mjs';
let hostFixture=null;
if(policy.hostFixture===true){
 const handle=await fs.open(path.join(root,'provider-request.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const info=await handle.stat();
  if(!info.isFile()||(info.mode&0o077)||info.size>26000)throw Error('protected_host_fixture_required');
  const raw=await handle.readFile('utf8');
  if(Buffer.byteLength(raw)>26000)throw Error('protected_host_fixture_required');
  hostFixture=JSON.parse(raw);
 }finally{await handle.close();}
 if(hostFixture.dataClass!=='synthetic'||!Number.isSafeInteger(hostFixture.expiresAt)||Date.now()>=hostFixture.expiresAt||hostFixture.expiresAt-Date.now()>600000)throw Error('expired_host_fixture');
 context=hostFixture.context;
 if(hostFixture.envelope.contextDigest!==await aiDigest(context)||hostFixture.envelope.disclosureDigest!==await aiDigest(disclosure))throw Error('host_fixture_changed');
}
const review=createAiPlanReviewer({validateRequest,validatePlan,validateDisclosure});
const label=value=>({...value,origin:'interactive-dev/mcp',provider_calls:0,execution_authorized:false,data_class:'synthetic'});
async function execute(){
 if(input.operation==='request'){
  if(typeof input.message!=='string'||!input.message.trim()||input.message.length>1600)throw Error('invalid_message');
  const envelope=hostFixture?hostFixture.envelope:{version:1,requestId:input.requestId,contextDigest:await aiDigest(context),disclosureId:disclosure.id,disclosureDigest:await aiDigest(disclosure),language:input.language,message:input.message,allowedTools:context.allowedTools,choices:context.choices};
  if(hostFixture&&(envelope.requestId!==input.requestId||envelope.message!==input.message||envelope.language!==input.language))throw Error('host_fixture_changed');
  if(!validateRequest(envelope)||!validateDisclosure(disclosure))throw Error('invalid_request');
  return label(await store.reserve({accountId:1,requestId:input.requestId,fingerprint:await aiDigest(envelope),envelope,context,accessScope:{kind:'public'}}));
 }
 if(input.operation==='context'){
  const state=await store.get(1,input.turnId);
  if(state.state==='awaiting_provider')await store.claim(1,input.turnId,crypto.randomUUID());
  if(!['awaiting_provider','running'].includes(state.state))return label(state);
  const data=await store.readInput(1,input.turnId);
  return label({turnId:input.turnId,state:'running',request:data.envelope,disclosure,...(hostFixture?{providerMessages:hostFixture.messages}:{}),expiresAt:data.expiresAt});
 }
 if(input.operation==='respond'){
  if(!validatePlan(input.plan))throw Error('invalid_ai_payload');
  const state=await store.get(1,input.turnId),planDigest=await aiDigest(input.plan);
  if(state.state==='completed'){
   if(state.result.planDigest!==planDigest)throw Error('ai_response_conflict');
   return label(state);
  }
  const data=await store.readInput(1,input.turnId);
  const proposal=await review({originalRequest:data.envelope,plan:input.plan,disclosure,currentContext:context,ownerBinding:{actorKey:context.actorKey,expiresAt:data.expiresAt}});
  const claim=db.prepare('SELECT claim_token FROM ai_turns WHERE id=? AND account_id=1').get(input.turnId)?.claim_token;
  if(!claim)throw Error('read_context_before_respond');
  const completed=await store.complete(1,input.turnId,claim,{proposal,planDigest,domainDispatch:false});
  if(hostFixture)await fs.writeFile(path.join(root,'provider-response.json'),JSON.stringify({plan:input.plan,planDigest,origin:'interactive-dev/mcp'})+'\n',{mode:0o600,flag:'wx'});
  return label(completed);
 }
 if(input.operation==='result')return label(await store.get(1,input.turnId));
 throw Error('unknown_operation');
}
try{await store.prune();console.log(JSON.stringify(await execute()));}
catch(error){console.log(JSON.stringify(label({status:'blocked',code:/^[a-z_]{1,60}$/.test(error.code||error.message)?error.code||error.message:'invalid_mcp_request'})));process.exitCode=1;}
finally{db.close();}
