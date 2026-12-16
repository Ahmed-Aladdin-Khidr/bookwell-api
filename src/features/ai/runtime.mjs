import {providerKnowledge} from './provider-knowledge.mjs';
import validatePlan from '@aladdin/bookwell-contract/validators/ai-plan';
import validateRequest from '@aladdin/bookwell-contract/validators/ai-bridge-request';
import validateDisclosure from '@aladdin/bookwell-contract/validators/ai-provider-disclosure';
import {ApiFailure} from '../../errors.mjs';
import {createAgentCapabilities} from './agent-capabilities.mjs';
import {createAiPlanReviewer,aiDigest} from './plan-review.mjs';
import {createAiReadTools} from './read-tools.mjs';
import {createKnowledgeRetriever} from './knowledge-retrieval.mjs';
import {documents,registry} from './public-knowledge.mjs';
import {d1AiTurns} from './d1-turns.mjs';
import {d1AiUsageLimits} from './usage-limits.mjs';
import {d1ProviderBudget} from './provider-budget.mjs';
import {createProviderRouter} from './provider-router.mjs';
import {createAppCheckVerifier} from './app-check.mjs';
import {createAiOrchestrator} from './orchestrator.mjs';
/** Construct after identity verification, with its own actor-bound authority.
 * No career/outreach store, browser, SQL tools or clinical data enters the agent.
 */
export function runtimeAi(env,{accounts,directory,availability,request}){
 if(env?.AI_ENABLED!=='true'||env?.AI_SHARED_BUDGET_READY!=='true'||!env.DB)return undefined;
 let routes,appIds;try{routes=JSON.parse(env.AI_ROUTES).routes;appIds=JSON.parse(env.AI_APP_IDS);}catch{return undefined;}
 const provider=createProviderRouter({routes,secrets:{gemini:env.AI_GEMINI_KEY,groq:env.AI_GROQ_KEY},ledger:d1ProviderBudget(env.DB)});
 return identity=>{
  const testUids=(env.AI_TEST_UIDS||'').split(',').filter(Boolean);
  if(env.AI_PUBLIC_ENABLED!=='true'&&!testUids.includes(identity.uid))throw new ApiFailure('service_not_ready',503);
  const capabilities=createAgentCapabilities({accounts});
  const authorizeAccess=async(accountId,scope)=>{
   const a=await accounts.getAccount(identity);return a.user.id===accountId&&(scope.kind==='public'||a.clinics.some(c=>c.clinicId===scope.clinicId&&(c.isOwner||['practitioner','dentist','receptionist'].includes(c.role))));
  };
  let knowledgePromise;
  const knowledge=()=>knowledgePromise??=(async()=>{const selected=await provider.preview({region:request?.cf?.country,adultConfirmed:true});const current=await providerKnowledge(selected.disclosure);return {documents:[...documents,...current.documents],registry:{...registry,...current.registry}};})();
  const retrieve=createKnowledgeRetriever({providerPolicy:{dataScope:'public_business'},readDocuments:async({language})=>(await knowledge()).documents.filter(d=>d.language===language&&d.kind==='product'&&d.visibility==='public'),readRegistry:async()=>(await knowledge()).registry,authorize:async current=>{
   if(current.uid!==identity.uid)throw new ApiFailure('ai_scope_forbidden',403);
   const a=await accounts.getAccount(current),memberships=a.clinics.map(c=>({clinicId:c.clinicId,role:c.isOwner?'owner':c.role}));
   return {actorKey:'account:'+a.user.id,active:true,memberships,revision:await aiDigest(memberships)};
  }});
  const runTools=createAiReadTools({review:createAiPlanReviewer({validatePlan,validateRequest,validateDisclosure}),authorizeTool:(who,token,plan,context)=>capabilities.authorize(who,token,plan,context),directory,availability});
  return createAiOrchestrator({accounts,directory,availability,capabilities,provider,retrieve,runTools,turns:d1AiTurns(env.DB,{authorizeAccess}),usage:d1AiUsageLimits(env.DB,{accounts,verifyRisk:createAppCheckVerifier({projectNumber:env.AI_FIREBASE_PROJECT_NUMBER,appIds})})});
 };
}
