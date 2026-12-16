import {AiPlanRejected} from './plan-review.mjs';
const reject=code=>{throw new AiPlanRejected(code);};

/** Domain reads only. The model never supplies database IDs, URLs or time ranges.
 * trustedTurn/currentContext come from actor-bound host storage, not the HTTP body.
 * Results go to the authenticated UI, never automatically back to the provider.
 */
export function createAiReadTools({review,authorizeTool,directory,availability,accounts}={}) {
 if(typeof review!=='function')reject('review_not_ready');
 if(typeof authorizeTool!=='function')reject('agent_authorizer_unavailable');
 return async function run({identity,authority,...turn}) {
  const snapshot=structuredClone(turn);
  const proposal=await review(snapshot),context=snapshot.currentContext;
  await authorizeTool(identity,authority,proposal,context);
  const finish=async result=>{await authorizeTool(identity,authority,proposal,context);return result;};
  const find=(ref,kind)=>{
   const matches=(context.bindings||[]).filter(b=>b.ref===ref&&b.kind===kind);
   if(matches.length!==1)reject('choice_not_available');
   return matches[0];
  };
  switch(proposal.tool){
   case 'clarify':return finish({component:'field_prompt',field:proposal.arguments.field,effect:'read_only'});
   case 'find_clinics':{
    if(typeof directory?.list!=='function')reject('domain_not_ready');
    return finish({component:'clinic_results',page:await directory.list({limit:12}),effect:'read_only'});
   }
   case 'find_slots':{
    if(typeof availability?.listPublicSlots!=='function')reject('domain_not_ready');
    const binding=find(proposal.arguments.clinicRef,'clinic');
    return finish({component:'slot_picker',page:await availability.listPublicSlots(binding.slug,{limit:12}),effect:'read_only'});
   }
   case 'prepare_booking':{
    if(typeof availability?.getPublicSlot!=='function'||typeof directory?.get!=='function')reject('domain_not_ready');
    const binding=find(proposal.arguments.slotRef,'slot');
    const clinic=await directory.get(binding.slug);
    const slot=await availability.getPublicSlot(binding.slug,binding.slotId);
    return finish({component:'appointment_review',clinic,slot,effect:'read_only',requiresConfirmation:true});
   }
   case 'answer_product_question':{
    const binding=find(proposal.arguments.sourceRef,'source');
    const source=(context.knowledge||[]).filter(s=>s.id===binding.sourceId);
    if(source.length!==1)reject('retrieval_source_changed');
    return finish({component:'knowledge_answer',title:source[0].title,text:source[0].text,citation:{id:source[0].id,title:source[0].title,sourceUrl:source[0].sourceUrl},effect:'read_only'});
   }
   case 'read_schedule':{
    const binding=find(proposal.arguments.clinicRef,'clinic');
    const windows=(context.scheduleWindows||[]).filter(w=>w.clinicRef===binding.ref&&w.day===proposal.arguments.day);
    if(windows.length!==1)reject('schedule_window_unavailable');
    // The agent needs a scoped UI handoff, not patient records. The native/web
    // component fetches its own schedule through the existing authenticated API,
    // which rechecks membership and practitioner assignment. No page/PII here.
    return finish({component:'schedule_list',clinicRef:binding.ref,day:proposal.arguments.day,effect:'ui_handoff',requiresAuthenticatedUi:true});
   }
   default:reject('tool_not_allowed');
  }
 };
}
