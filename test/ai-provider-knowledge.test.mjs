import test from 'node:test';import assert from 'node:assert/strict';import {providerKnowledge} from '../src/features/ai/provider-knowledge.mjs';import {providerDisclosure} from '../src/features/ai/provider-router.mjs';import {createKnowledgeRetriever} from '../src/features/ai/knowledge-retrieval.mjs';
test('current-provider privacy has bounded EN/AR sources, hashes, expiry and exact upstream policy URL',async()=>{
 for(const provider of ['gemini','groq']){
  const disclosure=providerDisclosure({provider,model:provider==='gemini'?'gemini-3.5-flash-lite':'qwen/qwen3.8-27b'}),corpus=await providerKnowledge(disclosure);
  const retrieve=createKnowledgeRetriever({now:()=>Date.parse('2026-12-16T12:00:00Z'),authorize:async()=>({actorKey:'synthetic',active:true,revision:1,memberships:[]}),readDocuments:async({language})=>corpus.documents.filter(d=>d.language===language),readRegistry:async()=>corpus.registry});
  for(const language of ['en','ar']){const r=await retrieve({identity:{},query:language==='ar'?'المزود الخصوصية':'provider privacy',language});assert.equal(r.status,'evidence');assert.equal(r.evidence[0].sourceUrl,disclosure.policyUrls[0]);assert(r.evidence[0].text.includes(provider==='gemini'?'Google':'Groq'));}
  const expired=createKnowledgeRetriever({now:()=>Date.parse('2026-12-24T12:00:00Z'),authorize:async()=>({actorKey:'synthetic',active:true,revision:1}),readDocuments:async()=>corpus.documents,readRegistry:async()=>corpus.registry});assert.equal((await expired({identity:{},query:'provider privacy',language:'en'})).status,'no_evidence');
 }
});
