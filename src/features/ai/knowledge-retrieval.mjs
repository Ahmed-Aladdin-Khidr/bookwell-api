import {aiDigest,AiPlanRejected} from './plan-review.mjs';
const fail=code=>{throw new AiPlanRejected(code);};
const stop=new Set(['the','a','an','is','are','to','of','and','in','on','for','can','i','my','do','does','it','هل','في','من','الى','إلى','على','و','ما','هو','هي']);
export function knowledgeTokens(text){return (text.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670]/g,'').match(/[\p{L}\p{N}]+/gu)||[]).filter(t=>!stop.has(t));}
export function knowledgePolicy(doc){return Object.fromEntries(['sourceId','kind','clinicId','visibility','language','effectiveAt','expiresAt','revision','sourceUrl'].map(k=>[k,doc[k]]));}
function visible(doc,access,clinicId,publicProviderOnly,now){
 if(doc.approved!==true||!['product','clinic_business'].includes(doc.kind)||!['public','staff_business'].includes(doc.visibility)||!['en','ar'].includes(doc.language))return false;
 if(!Number.isSafeInteger(doc.effectiveAt)||!Number.isSafeInteger(doc.expiresAt)||doc.effectiveAt>now||doc.expiresAt<=now)return false;
 if(doc.kind==='product'&&(doc.clinicId!==null||doc.visibility!=='public'))return false;
 if(doc.kind==='clinic_business'&&(!Number.isSafeInteger(doc.clinicId)||doc.clinicId<1||doc.clinicId!==clinicId))return false;
 if(publicProviderOnly&&doc.visibility!=='public')return false;
 if(doc.visibility==='staff_business'&&!(access.memberships||[]).some(m=>m.clinicId===doc.clinicId&&['owner','practitioner','receptionist'].includes(m.role)))return false;
 return true;
}

/** Lexical baseline with a provider-independent interface. No embeddings/API
 * calls or production registry activation. Read approved business/product sources
 * only. Patient/clinical records are categorically excluded before tokenization.
 * The host resolves identity/membership and current source registry independently.
 */
export function createKnowledgeRetriever({authorize,readDocuments,readRegistry,now=Date.now,providerPolicy={dataScope:'public_business'}}={}){
 if(![authorize,readDocuments,readRegistry].every(f=>typeof f==='function'))fail('retrieval_not_ready');
 const policy=structuredClone(providerPolicy);
 if(!['public_business','authorized_business'].includes(policy.dataScope)||(policy.dataScope==='authorized_business'&&policy.approvedPrivateBusiness!==true))fail('retrieval_provider_policy_required');
 const publicProviderOnly=policy.dataScope==='public_business';
 return async function retrieve(input){
  if(!input||Object.keys(input).some(k=>!['identity','query','language','clinicId','limit'].includes(k)))fail('invalid_retrieval_request');
  const {identity,query,language,clinicId=null,limit=5}=input;
  if(typeof query!=='string'||!query.trim()||query.length>1600||!['en','ar'].includes(language)||!Number.isInteger(limit)||limit<1||limit>5||typeof publicProviderOnly!=='boolean')fail('invalid_retrieval_request');
  if(clinicId!==null&&(!Number.isSafeInteger(clinicId)||clinicId<1))fail('invalid_retrieval_request');
  const access=structuredClone(await authorize(identity));
  if(!access?.actorKey||access.active!==true)fail('retrieval_access_denied');
  // The adapter must apply this predicate in its source query; repeat the checks
  // here defensively before content reaches a ranker/embedding/provider boundary.
  const registry=structuredClone(await readRegistry()),documents=structuredClone(await readDocuments({actorKey:access.actorKey,memberships:structuredClone(access.memberships||[]),clinicId,language,publicProviderOnly,maxDocuments:2000})),stamp=now();
  if(!Array.isArray(documents)||documents.length>2000)fail('retrieval_corpus_unavailable');
  const terms=[...new Set(knowledgeTokens(query))];if(!terms.length)return {status:'no_evidence',evidence:[],providerCalls:0};
  if(terms.length>64)fail('invalid_retrieval_request');
  const allowed=[],seen=new Set();
  // ACL + data class + expiry filtering precedes content access/tokenization.
  for(const doc of documents){
   if(!visible(doc,access,clinicId,publicProviderOnly,stamp)||doc.language!==language)continue;
   const current=registry?.[doc.sourceId];
   if(!current||current.approved!==true||current.revision!==doc.revision||current.chunks?.[doc.id]!==doc.contentHash)continue;
   if(current.policyHash!==await aiDigest(knowledgePolicy(doc)))fail('retrieval_source_changed');
   if(typeof doc.id!=='string'||seen.has(doc.id)||typeof doc.text!=='string'||doc.text.length>1200||typeof doc.title!=='string'||doc.title.length>150)fail('invalid_retrieval_document');
   let source;try{source=new URL(doc.sourceUrl);}catch{fail('invalid_retrieval_document');}
   if(source.protocol!=='https:'||source.username||source.password)fail('invalid_retrieval_document');
   if(await aiDigest({title:doc.title,text:doc.text})!==doc.contentHash)fail('retrieval_source_changed');
   seen.add(doc.id);const tokens=knowledgeTokens(doc.title+' '+doc.text),counts=new Map();for(const token of tokens)counts.set(token,(counts.get(token)||0)+1);
   allowed.push({doc,counts,length:tokens.length,policyHash:current.policyHash});
  }
  // N/DF/average length use only allowed documents: forbidden sources cannot
  // affect ranking scores or leak membership through corpus statistics.
  const average=allowed.reduce((n,d)=>n+d.length,0)/(allowed.length||1),N=allowed.length;
  const frequencies=new Map(terms.map(term=>[term,allowed.reduce((n,d)=>n+Number(d.counts.has(term)),0)]));
  const ranked=allowed.map(item=>{
   let score=0;
   for(const term of terms){const tf=item.counts.get(term)||0;if(!tf)continue;const df=frequencies.get(term);const idf=Math.log(1+(N-df+.5)/(df+.5));score+=idf*(tf*2.2)/(tf+1.2*(.25+.75*item.length/(average||1)));}
   return {doc:item.doc,score,policyHash:item.policyHash};
  }).filter(d=>d.score>0).sort((a,b)=>b.score-a.score||a.doc.id.localeCompare(b.doc.id)).slice(0,limit);
  const currentAccess=await authorize(identity),currentRegistry=await readRegistry();
  if(await aiDigest(access)!==await aiDigest(currentAccess))fail('retrieval_access_changed');
  for(const {doc,policyHash} of ranked){if(!visible(doc,currentAccess,clinicId,publicProviderOnly,now())||currentRegistry?.[doc.sourceId]?.approved!==true||currentRegistry?.[doc.sourceId]?.revision!==doc.revision||currentRegistry?.[doc.sourceId]?.policyHash!==policyHash||currentRegistry?.[doc.sourceId]?.chunks?.[doc.id]!==doc.contentHash)fail('retrieval_source_changed');}
  const evidence=ranked.map(({doc,score,policyHash})=>({id:doc.id,sourceId:doc.sourceId,revision:doc.revision,contentHash:doc.contentHash,policyHash,sourceUrl:doc.sourceUrl,language:doc.language,title:doc.title,text:doc.text,score}));
  return {status:evidence.length?'evidence':'no_evidence',evidence,contextDigest:await aiDigest({actor:access.actorKey,accessRevision:access.revision,clinicId,evidence:evidence.map(d=>({id:d.id,revision:d.revision,hash:d.contentHash,policyHash:d.policyHash}))}),providerCalls:0,answerGenerated:false};
 };
}
