// Pure proposal review. No model code, external requests or domain mutations.
// Callers MUST load the original request from trusted actor-bound server storage,
// and obtain currentContext from the existing authenticated domain services.
export class AiPlanRejected extends Error {
  constructor(code) { super(code); this.name = 'AiPlanRejected'; this.code = code; }
}
const fail = code => { throw new AiPlanRejected(code); };
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || (typeof value === 'number' && !Number.isFinite(value))) fail('invalid_context');
  return JSON.stringify(value);
}
export async function aiDigest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const components = Object.freeze({clarify:'field_prompt',find_clinics:'clinic_results',find_slots:'slot_picker',prepare_booking:'appointment_review',read_schedule:'schedule_list',answer_product_question:'knowledge_answer'});
export function createAiPlanReviewer({validateRequest, validatePlan, validateDisclosure} = {}) {
  if (![validateRequest, validatePlan, validateDisclosure].every(f => typeof f === 'function')) fail('contract_not_ready');
  return async function review({originalRequest, plan, disclosure, currentContext, ownerBinding, now = Date.now()}) {
    // Freeze the observed turn before asynchronous hashing; callers cannot swap
    // arguments or authority while a digest is pending.
    try { ({originalRequest,plan,disclosure,currentContext,ownerBinding}=structuredClone({originalRequest,plan,disclosure,currentContext,ownerBinding})); }
    catch { fail('invalid_ai_payload'); }
    // ownerBinding is trusted storage metadata, not part of the model envelope.
    if (!validateRequest(originalRequest) || !validatePlan(plan) || !validateDisclosure(disclosure)) fail('invalid_ai_payload');
    if (!ownerBinding || !Number.isSafeInteger(ownerBinding.expiresAt) || now >= ownerBinding.expiresAt || !Number.isSafeInteger(now)) fail('expired_request');
    if (!currentContext || typeof currentContext.actorKey !== 'string' || !currentContext.actorKey || currentContext.actorKey !== ownerBinding.actorKey) fail('actor_changed');
    if (originalRequest.requestId !== plan.requestId) fail('request_mismatch');
    if (originalRequest.contextDigest !== plan.contextDigest || originalRequest.contextDigest !== await aiDigest(currentContext)) fail('context_changed');
    if (disclosure.id !== originalRequest.disclosureId || originalRequest.disclosureDigest !== await aiDigest(disclosure)) fail('disclosure_changed');
    // A host-held current tool allowlist is checked as well as the old request.
    if (!Array.isArray(currentContext.allowedTools) || !currentContext.allowedTools.includes(plan.tool) || !originalRequest.allowedTools.includes(plan.tool)) fail('tool_not_allowed');
    const args = plan.arguments;
    const kind = plan.tool === 'prepare_booking' ? 'slot' : ['find_slots','read_schedule'].includes(plan.tool) ? 'clinic' : plan.tool==='answer_product_question'?'source':null;
    if (kind) {
      const ref = args[kind+'Ref'];
      const offered = originalRequest.choices.filter(c => c.ref === ref && c.kind === kind);
      const current = (currentContext.choices || []).filter(c => c.ref === ref && c.kind === kind);
      if (offered.length !== 1 || current.length !== 1) fail('choice_not_available');
    }
    if (plan.tool === 'read_schedule') {
      const date = new Date(args.day+'T00:00:00Z');
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== args.day) fail('invalid_day');
    }
    return Object.freeze({version:1,requestId:plan.requestId,tool:plan.tool,arguments:Object.freeze({...args}),component:components[plan.tool],effect:'proposal_only'});
  };
}
