import {readJson} from '../../json-body.mjs';
import {d1ProviderBudget} from './provider-budget.mjs';
/** Server-to-server quota only. Never returns prompts, account/clinic/career data
 * or provider credentials. The random shared quota key is separate from AI keys.
 */
export async function sharedBudgetHttp(request,env){
 const headers={'content-type':'application/json','cache-control':'no-store','x-robots-tag':'noindex, nofollow'};
 const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});
 if(request.method!=='POST'||request.headers.has('origin')||!env?.DB||typeof env.AI_SHARED_BUDGET_KEY!=='string'||env.AI_SHARED_BUDGET_KEY.length<40)return reply({code:'not_found'},404);
 const supplied=request.headers.get('authorization')||'';const expected='Bearer '+env.AI_SHARED_BUDGET_KEY;
 const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
 const a=await hash(supplied),b=await hash(expected);let mismatch=0;for(let i=0;i<a.length;i++)mismatch|=a[i]^b[i];
 if(mismatch)return reply({code:'not_found'},404);
 try{
  const body=await readJson(request,{limit:8192}),budget=d1ProviderBudget(env.DB);
  if(body.action==='reserve'){
   if(Object.keys(body).some(k=>!['action','taskId','logicalTask','route','provider','limits'].includes(k)))return reply({code:'invalid_request'},400);
   const lease=await budget.reserve(body);return lease?reply({lease}):reply({code:'quota_exhausted'},429);
  }
  if(body.action==='finish'){
   if(Object.keys(body).some(k=>!['action','lease','state'].includes(k)))return reply({code:'invalid_request'},400);
   await budget.finish(body);return reply({ok:true});
  }
  return reply({code:'invalid_request'},400);
 }catch{return reply({code:'quota_unavailable'},503);}
}
