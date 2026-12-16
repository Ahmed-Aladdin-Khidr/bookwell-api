import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,who} from './support/appointment-fixture.mjs';
import {publicDirectory} from '../src/features/directory/d1-directory.mjs';
import {publicAvailability} from '../src/features/availability/d1-availability.mjs';
import {createAiPlanReviewer,aiDigest} from '../src/features/ai/plan-review.mjs';
import {createAgentCapabilities} from '../src/features/ai/agent-capabilities.mjs';
import {createAiReadTools} from '../src/features/ai/read-tools.mjs';
import validatePlan from '@aladdin/bookwell-contract/validators/ai-plan';
import validateRequest from '@aladdin/bookwell-contract/validators/ai-bridge-request';
import validateDisclosure from '@aladdin/bookwell-contract/validators/ai-provider-disclosure';
const review=createAiPlanReviewer({validatePlan,validateRequest,validateDisclosure});
async function input(f,tool,args,extra={}){
 const context={actorKey:'account:'+f.users.patient.id,revision:1,allowedTools:[tool],choices:[{ref:'clinic_ref_01',kind:'clinic'},{ref:'slot_ref_01',kind:'slot'}],...extra};
 const disclosure={id:'synthetic_policy_01',providerName:'Synthetic fixture',modelName:'No provider',mode:'session_bridge',dataSummary:'Synthetic',retentionSummary:'Fixture',trainingSummary:'Unverified',processingSummary:'Local tests',policyUrls:['https://example.org/fixture-policy'],checkedAt:'2026-12-16'};
 const request={version:1,requestId:crypto.randomUUID(),contextDigest:await aiDigest(context),disclosureId:disclosure.id,disclosureDigest:await aiDigest(disclosure),language:'en',message:'Synthetic request',allowedTools:context.allowedTools,choices:context.choices};
 const capability=await f.capabilities.issue(who('patient'));
 return {authority:capability.token,identity:who('patient'),originalRequest:request,currentContext:context,disclosure,ownerBinding:{actorKey:context.actorKey,expiresAt:f.now()+10000},now:f.now(),plan:{version:1,requestId:request.requestId,contextDigest:request.contextDigest,tool,arguments:args}};
}
test('actual SQLite-backed directory/availability supply UI components; booking preview has no write',async t=>{
 const f=await fixture(t),slot=await f.slot(),directory=publicDirectory(f.database),availability=publicAvailability(f.database,{now:f.now});
 const capabilities=f.capabilities=createAgentCapabilities({accounts:f.accounts});
 const authorizedReview=async value=>review(value);
 const run=createAiReadTools({review:authorizedReview,authorizeTool:async(identity,authority,proposal,context)=>capabilities.authorize(identity,authority,proposal,context),directory,availability,accounts:f.accounts});
 const clinics=await run(await input(f,'find_clinics',{}));assert.equal(clinics.component,'clinic_results');assert.equal(clinics.page.clinics.length,1);
 const bindings=[{ref:'clinic_ref_01',kind:'clinic',slug:f.clinic.slug,clinicId:f.clinic.clinicId},{ref:'slot_ref_01',kind:'slot',slug:f.clinic.slug,slotId:slot.id}];
 // Read the canonical slug from the actual published directory result.
 for(const b of bindings)b.slug=clinics.page.clinics[0].slug;
 const slots=await run(await input(f,'find_slots',{clinicRef:'clinic_ref_01'},{bindings}));assert.equal(slots.page.slots[0].id,slot.id);
 const preview=await run(await input(f,'prepare_booking',{slotRef:'slot_ref_01'},{bindings}));assert.equal(preview.component,'appointment_review');assert.equal(preview.requiresConfirmation,true);
 assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM appointments').get().n,0);
});
test('real stale availability rejects a proposed booking preview',async t=>{
 const f=await fixture(t),slot=await f.slot();
 const directory=publicDirectory(f.database),clinic=(await directory.list()).clinics[0];
 const capabilities=f.capabilities=createAgentCapabilities({accounts:f.accounts});
 const authorizedReview=async value=>review(value);
 const run=createAiReadTools({review:authorizedReview,authorizeTool:async(identity,authority,proposal,context)=>capabilities.authorize(identity,authority,proposal,context),directory,availability:publicAvailability(f.database,{now:f.now})});
 const turn=await input(f,'prepare_booking',{slotRef:'slot_ref_01'},{bindings:[{kind:'slot',ref:'slot_ref_01',slug:clinic.slug,slotId:slot.id}]});
 await f.accounts.cancelSlot(who(),f.clinic.clinicId,slot.id);
 await assert.rejects(run(turn),{code:'slot_not_found'});
 assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM appointments').get().n,0);
});
test('private schedule uses existing membership checks, including a current unauthorized identity',async t=>{
 const f=await fixture(t);
 const capabilities=f.capabilities=createAgentCapabilities({accounts:f.accounts});
 const authorizedReview=async value=>review(value);
 const run=createAiReadTools({review:authorizedReview,authorizeTool:async(identity,authority,proposal,context)=>capabilities.authorize(identity,authority,proposal,context),accounts:f.accounts});
 const turn=await input(f,'read_schedule',{clinicRef:'clinic_ref_01',day:'2026-12-17'},{bindings:[{ref:'clinic_ref_01',kind:'clinic',clinicId:f.clinic.clinicId}],scheduleWindows:[{clinicRef:'clinic_ref_01',day:'2026-12-17',from:f.now(),until:f.now()+86400000}]});
 // Matching model/context references do not grant patient staff rights.
 await assert.rejects(run(turn),{code:'agent_tool_forbidden'});
});
test('authorized clinic agent receives only a UI handoff, never schedule records',async t=>{
 const f=await fixture(t);f.capabilities=createAgentCapabilities({accounts:f.accounts});
 const turn=await input(f,'read_schedule',{clinicRef:'clinic_ref_01',day:'2026-12-17'},{actorKey:'account:'+f.users.owner.id,bindings:[{ref:'clinic_ref_01',kind:'clinic',clinicId:f.clinic.clinicId}],scheduleWindows:[{clinicRef:'clinic_ref_01',day:'2026-12-17'}]});
 turn.identity=who();turn.authority=(await f.capabilities.issue(who(),{role:'clinic_assistant',clinicId:f.clinic.clinicId})).token;
 const run=createAiReadTools({review,authorizeTool:f.capabilities.authorize,accounts:{getSchedule(){throw Error('Private schedule must never be read by agent');}}});
 assert.deepEqual(await run(turn),{component:'schedule_list',clinicRef:'clinic_ref_01',day:'2026-12-17',effect:'ui_handoff',requiresAuthenticatedUi:true});
});
