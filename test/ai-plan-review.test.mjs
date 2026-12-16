import test from 'node:test';
import assert from 'node:assert/strict';
// Explicit unpublished local dependency for this isolated branch fixture only.
// Runtime wiring must use a reviewed generated SDK pin, not this sibling path.
import validatePlan from '@aladdin/bookwell-contract/validators/ai-plan';
import validateRequest from '@aladdin/bookwell-contract/validators/ai-bridge-request';
import validateDisclosure from '@aladdin/bookwell-contract/validators/ai-provider-disclosure';
import {aiDigest,createAiPlanReviewer} from '../src/features/ai/plan-review.mjs';
const review=createAiPlanReviewer({validatePlan,validateRequest,validateDisclosure});
async function fixture(){
 const currentContext={actorKey:'synthetic_actor_A',revision:1,allowedTools:['clarify','find_clinics','find_slots','prepare_booking','read_schedule'],choices:[{kind:'clinic',ref:'clinic_ref_01'},{kind:'slot',ref:'slot_ref_01'}]};
 const disclosure={id:'fixture_policy_01',providerName:'Synthetic policy fixture',modelName:'No connected provider',mode:'session_bridge',dataSummary:'Synthetic only',retentionSummary:'Fixture only; no provider claim',trainingSummary:'Unresolved in production',processingSummary:'No external calls',policyUrls:['https://example.org/fixture-policy'],checkedAt:'2026-12-16'};
 const originalRequest={version:1,requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',contextDigest:await aiDigest(currentContext),disclosureId:disclosure.id,disclosureDigest:await aiDigest(disclosure),language:'en',message:'Find sample times',allowedTools:currentContext.allowedTools,choices:currentContext.choices};
 const plan={version:1,requestId:originalRequest.requestId,contextDigest:originalRequest.contextDigest,tool:'find_slots',arguments:{clinicRef:'clinic_ref_01'}};
 return {originalRequest,plan,disclosure,currentContext,ownerBinding:{actorKey:currentContext.actorKey,expiresAt:2000},now:1000};
}
test('actual generated validators accept a grounded slot selector proposal without execution',async()=>{
 const f=await fixture(),result=await review(f);assert.equal(result.component,'slot_picker');assert.equal(result.effect,'proposal_only');assert.ok(Object.isFrozen(result.arguments));
});
test('actor, context revision and expiry cannot be changed to reuse a proposal',async()=>{
 for(const mutate of [f=>f.currentContext.actorKey='synthetic_actor_B',f=>f.currentContext.revision++,f=>f.now=2000]){
  const f=await fixture();mutate(f);await assert.rejects(review(f),{name:'AiPlanRejected'});
 }
});
test('provider changes are held even when the provider reuses a disclosure ID',async()=>{
 const f=await fixture();f.disclosure.retentionSummary='Changed terms';await assert.rejects(review(f),{code:'disclosure_changed'});
});
test('model cannot fabricate a choice or request identity',async()=>{
 const f=await fixture();f.plan.arguments.clinicRef='clinic_ref_wrong';await assert.rejects(review(f),{code:'choice_not_available'});
 const g=await fixture();g.plan.requestId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';await assert.rejects(review(g),{code:'request_mismatch'});
});
test('old tool permissions, invalid dates and cross-kind refs fail closed',async()=>{
 const f=await fixture();f.originalRequest.allowedTools=['clarify'];await assert.rejects(review(f),{code:'tool_not_allowed'});
 const g=await fixture();g.plan.tool='read_schedule';g.plan.arguments={clinicRef:'clinic_ref_01',day:'2026-02-31'};await assert.rejects(review(g),{code:'invalid_day'});
 const h=await fixture();h.plan.tool='prepare_booking';h.plan.arguments={slotRef:'clinic_ref_01'};await assert.rejects(review(h),{code:'choice_not_available'});
});
test('prompt-injection shaped extra fields cannot become actions or components',async()=>{
 const f=await fixture();f.plan.component='arbitrary_html';f.plan.approved=true;await assert.rejects(review(f),{code:'invalid_ai_payload'});
 const g=await fixture();g.plan.tool='execute_booking';await assert.rejects(review(g),{code:'invalid_ai_payload'});
});
test('proposal input cannot mutate while the review awaits hashing',async()=>{
 const f=await fixture();const pending=review(f);f.plan.arguments.clinicRef='changed_by_caller';const result=await pending;assert.equal(result.arguments.clinicRef,'clinic_ref_01');
});
test('provider cannot override UI language, CTA labels or navigation through a proposal',async()=>{
 for(const field of ['uiLanguage','uiLocale','ctaLabel','buttonText','textDirection','navigationUrl']){
  for(const target of ['plan','arguments']){
   const f=await fixture();
   if(target==='plan')f.plan[field]='untrusted model instruction';else f.plan.arguments[field]='untrusted model instruction';
   await assert.rejects(review(f),{code:'invalid_ai_payload'});
  }
 }
});
