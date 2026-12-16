import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,who} from './support/appointment-fixture.mjs';
import {createAgentCapabilities} from '../src/features/ai/agent-capabilities.mjs';
const schedule={tool:'read_schedule',arguments:{clinicRef:'clinic_ref_01'}};
const context=(f,uid='owner',clinicId=f.clinic.clinicId)=>({actorKey:'account:'+f.users[uid].id,bindings:[{ref:'clinic_ref_01',kind:'clinic',clinicId}]});
test('serialized or forged grants and another identity cannot acquire authority',async t=>{
 const f=await fixture(t),caps=createAgentCapabilities({accounts:f.accounts}),grant=await caps.issue(who());
 for(const token of [{},structuredClone(grant.token),JSON.parse(JSON.stringify(grant.summary))])await assert.rejects(caps.authorize(who(),token,{tool:'find_clinics'},context(f)),{code:'agent_capability_required'});
 await assert.rejects(caps.authorize(who('patient'),grant.token,{tool:'find_clinics'},context(f,'patient')),{code:'agent_capability_required'});
 await assert.rejects(caps.issue(who('patient'),{role:'clinic_assistant',clinicId:f.clinic.clinicId}),{code:'agent_scope_forbidden'});
});
test('patient role cannot use clinic tools even when account owns a clinic',async t=>{
 const f=await fixture(t),caps=createAgentCapabilities({accounts:f.accounts}),grant=await caps.issue(who());
 await assert.rejects(caps.authorize(who(),grant.token,schedule,context(f)),{code:'agent_tool_forbidden'});
});
test('clinic role is confined to selected clinic and current membership',async t=>{
 const f=await fixture(t),caps=createAgentCapabilities({accounts:f.accounts}),identity=who('reception');
 const grant=await caps.issue(identity,{role:'clinic_assistant',clinicId:f.clinic.clinicId});
 assert.equal((await caps.authorize(identity,grant.token,schedule,context(f,'reception'))).clinicId,f.clinic.clinicId);
 await assert.rejects(caps.authorize(identity,grant.token,schedule,context(f,'reception',f.clinic.clinicId+1)),{code:'agent_scope_forbidden'});
 f.sqlite.prepare('DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?').run(f.clinic.clinicId,f.users.reception.id);
 await assert.rejects(caps.authorize(identity,grant.token,schedule,context(f,'reception')),{code:'agent_scope_forbidden'});
});
