// One synthetic real-orchestrator → current-session MCP → reviewed-result cycle.
// No credentials, network provider, real account or clinic data. Run from repo root.
import fs from 'node:fs/promises';import path from 'node:path';
import {fixture,who} from '../test/support/appointment-fixture.mjs';
import {publicDirectory} from '../src/features/directory/d1-directory.mjs';import {publicAvailability} from '../src/features/availability/d1-availability.mjs';
import {createAgentCapabilities} from '../src/features/ai/agent-capabilities.mjs';import {createAiPlanReviewer,aiDigest} from '../src/features/ai/plan-review.mjs';
import {createAiReadTools} from '../src/features/ai/read-tools.mjs';import {d1AiTurns} from '../src/features/ai/d1-turns.mjs';import {d1AiUsageLimits} from '../src/features/ai/usage-limits.mjs';import {createAiOrchestrator} from '../src/features/ai/orchestrator.mjs';
import {createKnowledgeRetriever} from '../src/features/ai/knowledge-retrieval.mjs';import {documents,registry} from '../src/features/ai/public-knowledge.mjs';import {sessionDisclosure as disclosure} from '../src/features/ai/session-disclosure.mjs';
import validatePlan from '@aladdin/bookwell-contract/validators/ai-plan';import validateRequest from '@aladdin/bookwell-contract/validators/ai-bridge-request';import validateDisclosure from '@aladdin/bookwell-contract/validators/ai-provider-disclosure';
const repo=path.resolve(import.meta.dirname,'../../..'),root=path.resolve(process.argv[2]||'');
if(!root.startsWith(path.join(repo,'private/bookwell-ai-session/fixtures/')))throw Error('protected_fixture_required');
await fs.mkdir(root,{mode:0o700});await fs.writeFile(path.join(root,'policy.json'),JSON.stringify({enabled:true,actor:'Ahmed Aladdin',scope:'bookwell-clinic-tools',dataClass:'synthetic',revision:1,hostFixture:true}),{mode:0o600,flag:'wx'});
const cleanup=[],f=await fixture({after:fn=>cleanup.push(fn)});
try{
 for(const file of ['0020_ai_turns.sql','0021_ai_usage_limits.sql'])f.sqlite.exec(await fs.readFile(new URL('../migrations/'+file,import.meta.url),'utf8'));
 const directory=publicDirectory(f.database),availability=publicAvailability(f.database,{now:f.now}),capabilities=createAgentCapabilities({accounts:f.accounts}),digest=await aiDigest(disclosure);
 const retrieve=createKnowledgeRetriever({authorize:async()=>({actorKey:'account:'+f.users.patient.id,active:true,revision:1,memberships:[]}),readDocuments:async({language})=>documents.filter(d=>d.language===language),readRegistry:async()=>registry});
 const turns=d1AiTurns(f.database,{authorizeAccess:async(id,scope)=>id===f.users.patient.id&&scope.kind==='public'});
 const runTools=createAiReadTools({review:createAiPlanReviewer({validatePlan,validateRequest,validateDisclosure}),authorizeTool:(identity,token,plan,context)=>capabilities.authorize(identity,token,plan,context),directory,availability});
 let cycles=0;
 const provider={preview:async()=>({disclosure,disclosureDigest:digest}),select:async()=>({token:{},disclosure,disclosureDigest:digest}),generate:async(_token,{messages})=>{
  cycles++;const input=JSON.parse(messages[1].content),row=f.sqlite.prepare('SELECT context_json FROM ai_turns WHERE account_id=? AND request_id=?').get(f.users.patient.id,input.request.requestId);
  await fs.writeFile(path.join(root,'provider-request.json'),JSON.stringify({dataClass:'synthetic',expiresAt:Date.now()+300000,envelope:input.request,context:JSON.parse(row.context_json),messages})+'\n',{mode:0o600,flag:'wx'});
  await fs.writeFile(path.join(root,'mcp-request-arguments.json'),JSON.stringify({request_id:input.request.requestId,message:input.request.message,language:input.request.language}),{mode:0o600,flag:'wx'});
  process.stdout.write(JSON.stringify({status:'awaiting_current_session_mcp',fixture:root,requestId:input.request.requestId,externalInferenceCalls:0})+'\n');
  const deadline=Date.now()+180000;
  while(Date.now()<deadline){try{return {plan:JSON.parse(await fs.readFile(path.join(root,'provider-response.json'),'utf8')).plan};}catch(error){if(error.code!=='ENOENT')throw error;}await new Promise(r=>setTimeout(r,200));}
  throw Error('mcp_session_response_timeout');
 }};
 const host=createAiOrchestrator({accounts:f.accounts,directory,availability,capabilities,turns,provider,runTools,retrieve,usage:d1AiUsageLimits(f.database,{accounts:f.accounts,verifyRisk:async()=>true})});
 const result=await host.submit(who('patient'),new Request('https://api.example.invalid/v1/me/ai/turns'),{requestId:crypto.randomUUID(),message:'I have an iPhone and cannot find an App Store download. How should I use Bookwell?',role:'patient_assistant',uiLocale:'en',adultConfirmed:true,disclosureDigest:digest},{region:'EG'});
 if(result.component!=='knowledge_answer'||!result.text.includes('iPhone')||!result.text.includes('web app')||!result.citation?.sourceUrl)throw Error('grounded_acceptance_failed');
 const receipt={passed:true,origin:'interactive-dev/mcp',externalInferenceCalls:0,mcpCycles:cycles,dataClass:'synthetic',component:result.component,result,appointmentsWritten:f.sqlite.prepare('SELECT COUNT(*) n FROM appointments').get().n,turnInputCleared:f.sqlite.prepare('SELECT context_json FROM ai_turns').get().context_json==='{}',productionAcceptance:false};
 await fs.writeFile(path.join(root,'host-receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});console.log(JSON.stringify({passed:true,component:result.component,externalInferenceCalls:0,receipt:path.join(root,'host-receipt.json')}));
}finally{for(const close of cleanup)close();}
