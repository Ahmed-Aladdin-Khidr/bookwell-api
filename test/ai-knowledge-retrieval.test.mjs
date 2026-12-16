import test from 'node:test';
import assert from 'node:assert/strict';
import {aiDigest} from '../src/features/ai/plan-review.mjs';
import {createKnowledgeRetriever,knowledgePolicy} from '../src/features/ai/knowledge-retrieval.mjs';
async function document(id,extra={}){
 const doc={id,sourceId:id,kind:'product',clinicId:null,visibility:'public',language:'en',approved:true,effectiveAt:1,expiresAt:2000,revision:'v1',sourceUrl:'https://example.org/synthetic/'+id,title:'Synthetic Bookwell support',text:'iPhone public access uses the installable web app.',...extra};
 doc.contentHash=await aiDigest({title:doc.title,text:doc.text});doc.policyHash=await aiDigest(knowledgePolicy(doc));return doc;
}
function fixture(docs,{scope,registry:custom,providerPolicy}={}){
 const access=scope||{actorKey:'synthetic_A',active:true,revision:1,memberships:[{clinicId:1,role:'owner'}]};
 const registry=custom||Object.fromEntries(docs.map(d=>[d.sourceId,{approved:true,revision:d.revision,policyHash:d.policyHash,chunks:{[d.id]:d.contentHash}}]));
 return {access,registry,run:createKnowledgeRetriever({providerPolicy,authorize:async()=>access,readDocuments:async()=>docs,readRegistry:async()=>registry,now:()=>1000})};
}
const query={identity:{uid:'synthetic'},query:'iPhone web app',language:'en'};
test('approved current evidence is cited and hashed without generating an answer',async()=>{
 const f=fixture([await document('install')]),r=await f.run(query);assert.equal(r.status,'evidence');assert.equal(r.evidence[0].sourceId,'install');assert.equal(r.answerGenerated,false);assert.equal(r.providerCalls,0);
});
test('unapproved, stale, patient and other-clinic records cannot enter ranking',async()=>{
 const good=await document('good');const blocked=[await document('privateB',{kind:'clinic_business',clinicId:2,visibility:'staff_business'}),await document('patient',{kind:'patient_record'}),await document('old',{expiresAt:900}),await document('unapproved',{approved:false})];
 const baseline=await fixture([good]).run({...query,clinicId:1}),mixed=await fixture([good,...blocked]).run({...query,clinicId:1});assert.deepEqual(mixed,baseline);
});
test('even authorized staff business content is withheld from public-only provider context',async()=>{
 const d=await document('staff',{kind:'clinic_business',clinicId:1,visibility:'staff_business'}),f=fixture([d]);
 assert.equal((await f.run({...query,clinicId:1})).status,'no_evidence');
 await assert.rejects(f.run({...query,clinicId:1,publicProviderOnly:false}),{code:'invalid_retrieval_request'});
 const privateHost=fixture([d],{providerPolicy:{dataScope:'authorized_business',approvedPrivateBusiness:true}});
 assert.equal((await privateHost.run({...query,clinicId:1})).evidence.length,1);
});
test('current source registry prevents superseded/deleted evidence and detects content tampering',async()=>{
 const d=await document('doc'),f=fixture([d]);f.registry.doc.revision='v2';assert.equal((await f.run(query)).status,'no_evidence');
 const broken={...d,text:'Changed content under the old hash'};await assert.rejects(fixture([broken]).run(query),{code:'retrieval_source_changed'});
});
test('permission change while retrieval is running discards results',async()=>{
 const d=await document('doc');let calls=0;const run=createKnowledgeRetriever({authorize:async()=>({actorKey:'A',active:true,revision:++calls,memberships:[]}),readDocuments:async()=>[d],readRegistry:async()=>({doc:{approved:true,revision:d.revision,policyHash:d.policyHash,chunks:{[d.id]:d.contentHash}}}),now:()=>1000});await assert.rejects(run(query),{code:'retrieval_access_changed'});
});
test('tampered visibility or tenant metadata cannot launder private content into a public provider',async()=>{
 const d=await document('private',{kind:'clinic_business',clinicId:2,visibility:'staff_business'});
 const changed={...d,clinicId:1,visibility:'public'};await assert.rejects(fixture([changed]).run({...query,clinicId:1}),{code:'retrieval_source_changed'});
});
test('Arabic evidence is retrieved in its own language and budget remains bounded',async()=>{
 const d=await document('ar',{language:'ar',title:'تثبيت التطبيق',text:'يمكن استخدام تطبيق الويب على آيفون.'});const r=await fixture([d]).run({...query,query:'تطبيق آيفون',language:'ar'});assert.equal(r.evidence.length,1);assert.equal(r.evidence[0].language,'ar');
 await assert.rejects(fixture([d]).run({...query,limit:6}),{code:'invalid_retrieval_request'});
});
