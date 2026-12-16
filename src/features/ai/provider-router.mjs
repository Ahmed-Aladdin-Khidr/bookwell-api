import {aiDigest} from './plan-review.mjs';
import {ApiFailure} from '../../errors.mjs';
const OWNER='ahmed3laa3132@gmail.com';
const fail=(code,status=503)=>{throw new ApiFailure(code,status);};
const routeId=r=>r.provider+'/'+r.model;
const LIMIT=20000;
function eligible(r,now){
 const age=now-Date.parse(r.verified_at);
 return r.enabled===true&&r.owner===OWNER&&r.free_tier_verified===true&&r.no_paid_fallback===true&&r.public_business_data_policy_reviewed===true&&r.test_passed===true&&age>=0&&age<7*86400000&&r.model_allowlist?.includes(r.model)&&/^[a-f0-9]{64}$/.test(r.credential_fingerprint||'')&&(
 r.provider==='groq'&&['qwen/qwen3.8-27b','openai/gpt-oss-20b'].includes(r.model)||r.provider==='gemini'&&/^gemini-[a-z0-9.-]{3,70}$/.test(r.model)&&typeof r.serving_model==='string'&&(r.serving_model===r.model||r.serving_model.startsWith(r.model+'-')));
}
export function providerDisclosure(route){
 const gemini=route.provider==='gemini';
 return {id:'bookwell_'+route.provider+'_20261216',providerName:gemini?'Google Gemini':'Groq',modelName:route.model,mode:'hosted_api',dataSummary:'Only public clinic options, product guidance and locally reduced booking intent are sent. No raw message, patient record, contact details or account identity is sent.',retentionSummary:gemini?'Google processes unpaid API inputs and responses under its unpaid-service terms. Do not send sensitive or personal information.':'Groq does not retain inference content by default, but reliability or abuse investigations may retain it for up to 30 days. No zero-retention setting is claimed.',trainingSummary:gemini?'Unpaid inputs and outputs can be used to improve Google products and models and may be reviewed by humans.':'No guarantee about organization-specific data controls is made. Review Groq’s current data policy.',processingSummary:'Processed by '+(gemini?'Google':'Groq')+' infrastructure, not a private on-device agent. Ask Ahmed privately about a separately scoped private business agent.',policyUrls:[gemini?'https://ai.google.dev/gemini-api/terms':'https://console.groq.com/docs/your-data'],checkedAt:'2026-12-16'};
}
async function boundedJson(response){
 const reader=response.body?.getReader();if(!reader)fail('invalid_provider_response');const chunks=[];let n=0;
 while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>LIMIT){await reader.cancel();fail('invalid_provider_response');}chunks.push(value);}
 const bytes=new Uint8Array(n);let offset=0;for(const v of chunks){bytes.set(v,offset);offset+=v.length;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail('invalid_provider_response');}
}
/** Ported from outreach ai.py/gemini_transport.py: same inspected models,
 * verified route/key fingerprint, no redirected credentials, bounded JSON and
 * exact Gemini serving identity. Automatic selection is PRE-DISPATCH only.
 * A single call never changes provider/model after any attempted dispatch.
 * Shared quota is reserved before selection is published in the UI.
 */
export function createProviderRouter({routes,secrets,ledger,fetch:send=globalThis.fetch,now=Date.now}={}){
 if(!Array.isArray(routes)||typeof ledger?.reserve!=='function'||typeof ledger?.finish!=='function')throw Error('provider_configuration_required');
 const selected=new WeakMap();
 return {
  async preview({region,adultConfirmed}){
   if(adultConfirmed!==true)fail('ai_adult_confirmation_required',403);
   for(const route of routes){
    if(!eligible(route,now())||typeof secrets?.[route.provider]!=='string')continue;
    if(route.provider==='gemini'&&(!region||['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IS','IE','IT','LV','LI','LT','LU','MT','NL','NO','PL','PT','RO','SK','SI','ES','SE','CH','GB','XX','T1'].includes(region)))continue;
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(secrets[route.provider].trim()));
    if([...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('')!==route.credential_fingerprint)continue;
    if(typeof ledger.available==='function'&&!await ledger.available({provider:route.provider,limits:route.provider_limits}))continue;
    const disclosure=providerDisclosure(route);return {disclosure,disclosureDigest:await aiDigest(disclosure)};
   }fail('ai_provider_unavailable');
  },
  async select({taskId,region,adultConfirmed}){
   if(adultConfirmed!==true)fail('ai_adult_confirmation_required',403);
   for(const route of routes){
    if(!eligible(route,now()))continue;
    // Gemini unpaid is not eligible for EEA/CH/UK client access. Fail closed
    // unless the verified edge region is explicitly outside this set.
    if(route.provider==='gemini'&&(!region||['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IS','IE','IT','LV','LI','LT','LU','MT','NL','NO','PL','PT','RO','SK','SI','ES','SE','CH','GB','XX','T1'].includes(region)))continue;
    const key=secrets?.[route.provider];if(typeof key!=='string'||!key.trim())continue;
    const fingerprint=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key.trim()));
    if([...new Uint8Array(fingerprint)].map(n=>n.toString(16).padStart(2,'0')).join('')!==route.credential_fingerprint)continue;
    const lease=await ledger.reserve({taskId,route:routeId(route),provider:route.provider,limits:route.provider_limits,now:now()});
    if(!lease)continue;const token=Object.freeze({}),disclosure=providerDisclosure(route);
    selected.set(token,{route:structuredClone(route),key:key.trim(),lease,taskId,claimed:false,expiresAt:now()+600000});
    return {token,route:routeId(route),disclosure,disclosureDigest:await aiDigest(disclosure)};
   }
   fail('ai_provider_unavailable');
  },
  async generate(token,{messages,disclosureDigest,maxOutputTokens=600}){
   const value=selected.get(token);if(!value||value.claimed||now()>=value.expiresAt)fail('ai_provider_selection_expired',409);
   if(disclosureDigest!==await aiDigest(providerDisclosure(value.route)))fail('disclosure_changed',409);
   if(!Array.isArray(messages)||messages.length!==2||messages[0].role!=='system'||messages[1].role!=='user'||messages.some(m=>typeof m.content!=='string')||JSON.stringify(messages).length>9000||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1||maxOutputTokens>600)fail('invalid_provider_input',400);
   value.claimed=true;const {route,key}=value,gemini=route.provider==='gemini';
   const body=gemini?{systemInstruction:{parts:[{text:messages[0].content}]},contents:[{role:'user',parts:[{text:messages[1].content}]}],generationConfig:{temperature:0.2,maxOutputTokens,responseMimeType:'application/json',candidateCount:1}}:{model:route.model,messages,temperature:0.2,max_completion_tokens:maxOutputTokens,stream:false,response_format:{type:'json_object'},...(route.model==='qwen/qwen3.8-27b'?{reasoning_effort:'none',reasoning_format:'hidden'}:{reasoning_effort:'low',reasoning_format:'hidden'})};
   let state='uncertain';
   try{
    const response=await send(gemini?'https://generativelanguage.googleapis.com/v1beta/models/'+route.model+':generateContent':'https://api.groq.com/openai/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json',...(gemini?{'x-goog-api-key':key}:{authorization:'Bearer '+key})},body:JSON.stringify(body)});
    if(!response.ok){state='failed';await response.body?.cancel();fail(response.status===429?'ai_provider_quota':'provider_unavailable');}
    const data=await boundedJson(response);let content;
    if(gemini){if(data.modelVersion!==route.serving_model||data.candidates?.length!==1||data.candidates[0].finishReason!=='STOP')fail('invalid_provider_response');const parts=data.candidates[0].content?.parts;if(!Array.isArray(parts)||!parts.length||parts.some(p=>Object.keys(p).some(k=>!['text','thought','thoughtSignature'].includes(k))||typeof p.text!=='string'||p.thought||('thoughtSignature' in p&&typeof p.thoughtSignature!=='string')))fail('invalid_provider_response');content=parts.map(p=>p.text).join('');}
    else{if(data.model!==route.model||data.choices?.length!==1||data.choices[0].finish_reason!=='stop'||data.choices[0].message?.tool_calls)fail('invalid_provider_response');content=data.choices[0].message?.content;}
    if(typeof content!=='string'||content.length>10000)fail('invalid_provider_response');let plan;try{plan=JSON.parse(content);}catch{fail('invalid_provider_response');}
    state='finished';return {plan,provider:route.provider,model:route.model};
   }finally{await ledger.finish({lease:value.lease,state});}
  },
 };
}
