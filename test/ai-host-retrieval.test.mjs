import test from 'node:test';import assert from 'node:assert/strict';import {documents,registry} from '../src/features/ai/public-knowledge.mjs';import {providerKnowledge} from '../src/features/ai/provider-knowledge.mjs';import {providerDisclosure} from '../src/features/ai/provider-router.mjs';import {createKnowledgeRetriever} from '../src/features/ai/knowledge-retrieval.mjs';import {publicKnowledgeQuery} from '../src/features/ai/retrieval-query.mjs';
for(const provider of ['gemini','groq'])for(const language of ['en','ar'])test('actual host topic queries retrieve current '+provider+'/'+language+' evidence',async()=>{
 const policy=await providerKnowledge(providerDisclosure({provider,model:provider==='gemini'?'gemini-3.5-flash-lite':'qwen/qwen3.8-27b'}));const all=[...documents,...policy.documents];
 const retrieve=createKnowledgeRetriever({now:()=>Date.parse('2026-12-16T12:00:00Z'),authorize:async()=>({actorKey:'synthetic',active:true,revision:1,memberships:[]}),readDocuments:async({language})=>all.filter(d=>d.language===language),readRegistry:async()=>({...registry,...policy.registry})});
 for(const [topic,expected]of [['installation','bookwell-installation-'],['notifications','bookwell-notifications-'],['privacy','bookwell-current-provider-'],['deferred','bookwell-deferred-'],['separation','bookwell-separation-']]){
  const value=await retrieve({identity:{},language,query:publicKnowledgeQuery({topic},language),limit:2});assert.equal(value.status,'evidence');assert.equal(value.evidence[0].id,expected+language);
 }
});
