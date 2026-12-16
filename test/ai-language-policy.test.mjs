import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveConversationLanguage as resolve} from '../src/features/ai/language-policy.mjs';
const cases=[
 ['Can I book an appointment tomorrow?','en'],['Show available clinics please','en'],['Hello','en'],['yes','en'],
 ['عايز احجز في العيادة بكرة','ar'],['هل تطبيق آيفون متاح؟','ar'],['أريد موعدًا غدًا','ar'],['نعم','ar'],
 ['عايز احجز في Bookwell على iPhone','ar'],['هل Google او Groq مزود الذكاء الاصطناعي؟','ar'],
 ['عايز موعد tomorrow please','mixed'],['Bookwell','ambiguous'],['Gemini API','ambiguous'],['10:30','ambiguous'],['👍','ambiguous'],
 ['bonjour je voudrais un rendezvous','ambiguous'],['quiero reservar una cita','ambiguous'],['Ich möchte einen Termin','ambiguous'],
 ['3ayez a7gez bokra','ambiguous'],['予約したいです','ambiguous'],['میں ملاقات چاہتا ہوں','ambiguous'],['من می خواهم وقت بگیرم','ambiguous'],
];
for(const [message,detected] of cases)test('local language routing: '+message,()=>{const r=resolve({message});assert.equal(r.detected,detected);assert.equal(r.providerCalls,0);assert.equal(r.uiLocaleChanged,false);if(['mixed','ambiguous'].includes(detected))assert.equal(r.requiresLanguageChoice,true);});
test('explicit reply preference does not change detected language or UI locale',()=>{assert.deepEqual(resolve({message:'عايز احجز في العيادة',preferredReplyLanguage:'en'}),{detected:'ar',replyLanguage:'en',requiresLanguageChoice:false,reason:'explicit_preference',uiLocaleChanged:false,providerCalls:0});});
test('neutral and mixed replies may retain explicit conversation context',()=>{for(const message of ['10:30','عايز موعد tomorrow please'])assert.equal(resolve({message,conversationLanguage:'ar'}).replyLanguage,'ar');});
test('unsupported language asks even when previous conversation was English',()=>{assert.equal(resolve({message:'bonjour je voudrais un rendezvous',conversationLanguage:'en'}).requiresLanguageChoice,true);});
test('invalid language inputs fail locally',()=>{for(const args of [{message:''},{message:'x'.repeat(1601)},{message:'hi',preferredReplyLanguage:'fr'}])assert.throws(()=>resolve(args),TypeError);});
