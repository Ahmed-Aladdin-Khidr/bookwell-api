import {AiPlanRejected,aiDigest} from './plan-review.mjs';
const deny=code=>{throw new AiPlanRejected(code);};
const publicTools=['clarify','find_clinics','find_slots','prepare_booking','answer_product_question'];
/** Capabilities live only inside the authenticated server. JSON, model output,
 * MCP arguments and a shared provider key cannot manufacture these objects.
 */
export function createAgentCapabilities({accounts}={}){
 if(typeof accounts?.getAccount!=='function')deny('agent_authorizer_unavailable');
 const issued=new WeakMap();
 async function current(identity,role,clinicId){
  if(!identity?.uid||identity.emailVerified!==true)deny('agent_identity_required');
  const account=await accounts.getAccount(identity);
  if(!Number.isSafeInteger(account?.user?.id))deny('agent_identity_required');
  if(!['patient_assistant','clinic_assistant'].includes(role))deny('agent_role_not_allowed');
  let member=null;
  if(role==='clinic_assistant'){
   if(!Number.isSafeInteger(clinicId)||clinicId<1)deny('agent_clinic_required');
   member=account.clinics.find(c=>c.clinicId===clinicId);
   if(!member||(!member.isOwner&&!['practitioner','dentist','receptionist'].includes(member.role)))deny('agent_scope_forbidden');
  }else if(clinicId!==null)deny('agent_scope_forbidden');
  const tools=role==='clinic_assistant'?[...publicTools,'read_schedule']:[...publicTools];
  return {actorKey:'account:'+account.user.id,role,clinicId,tools,revision:await aiDigest({accountId:account.user.id,role,clinicId,membership:member?{role:member.role,isOwner:member.isOwner}:null})};
 }
 return {
  async issue(identity,{role='patient_assistant',clinicId=null}={}){
   const grant=await current(identity,role,clinicId),token=Object.freeze({});
   issued.set(token,{...grant,uid:identity.uid});
   return {token,summary:Object.freeze({...grant,tools:Object.freeze([...grant.tools])})};
  },
  async authorize(identity,token,proposal,context){
   const old=issued.get(token);if(!old||identity?.uid!==old.uid)deny('agent_capability_required');
   const fresh=await current(identity,old.role,old.clinicId);
   if(fresh.revision!==old.revision||fresh.actorKey!==context?.actorKey)deny('agent_authority_changed');
   if(!fresh.tools.includes(proposal.tool))deny('agent_tool_forbidden');
   if(proposal.tool==='read_schedule'){
    const selected=(context.bindings||[]).filter(b=>b.ref===proposal.arguments.clinicRef&&b.kind==='clinic');
    if(selected.length!==1||selected[0].clinicId!==fresh.clinicId)deny('agent_scope_forbidden');
   }
   return fresh;
  },
 };
}
