import {aiDigest} from './plan-review.mjs';
import {knowledgePolicy} from './knowledge-retrieval.mjs';
/** Host-authored facts for the exact currently disclosed provider, not a client
 * supplied source. Generated from the reviewed policy disclosure, with expiry.
 */
export async function providerKnowledge(disclosure){
 if(disclosure.mode!=='hosted_api'||!['Google Gemini','Groq'].includes(disclosure.providerName))return {documents:[],registry:{}};
 const revision=await aiDigest(disclosure),effectiveAt=Date.parse(disclosure.checkedAt+'T00:00:00Z');
 const gemini=disclosure.providerName==='Google Gemini';
 const ar=gemini?'تستخدم هذه المساعدة Google Gemini عبر خوادم Google، وليست وكيلًا خاصًا على الجهاز. تُرسل فقط خيارات العيادات العامة وإرشادات المنتج وطلب حجز مختزل محليًا؛ لا تُرسل الرسالة الأصلية أو بيانات المرضى أو معلومات الاتصال أو هوية الحساب. قد تستخدم Google مدخلات ومخرجات الخدمة المجانية لتحسين منتجاتها ونماذجها، وقد يراجعها أشخاص. لا ترسل معلومات شخصية أو سرية.':'تستخدم هذه المساعدة Groq عبر خوادم Groq، وليست وكيلًا خاصًا على الجهاز. تُرسل فقط خيارات العيادات العامة وإرشادات المنتج وطلب حجز مختزل محليًا؛ لا تُرسل الرسالة الأصلية أو بيانات المرضى أو معلومات الاتصال أو هوية الحساب. لا تحتفظ Groq بمحتوى طلبات الاستدلال افتراضيًا، لكنها قد تسجله للتحقيق في الأعطال أو إساءة الاستخدام لمدة تصل إلى ٣٠ يومًا. لا ندعي تفعيل إعداد انعدام الاحتفاظ بالمعلومات في هذا الحساب.';
 const documents=[];
 for(const language of ['en','ar']){
  const title=language==='ar'?'المزود الحالي والخصوصية: '+disclosure.providerName:'Current provider and privacy: '+disclosure.providerName;
  const text=language==='ar'?ar:[disclosure.dataSummary,disclosure.retentionSummary,disclosure.trainingSummary,disclosure.processingSummary].join(' ');
  const doc={id:'bookwell-current-provider-'+language,sourceId:'bookwell-current-provider-'+language,kind:'product',clinicId:null,visibility:'public',language,approved:true,effectiveAt,expiresAt:effectiveAt+7*86400000,revision,sourceUrl:disclosure.policyUrls[0],title,text};
  doc.contentHash=await aiDigest({title,text});doc.policyHash=await aiDigest(knowledgePolicy(doc));documents.push(doc);
 }
 const registry=Object.fromEntries(documents.map(d=>[d.sourceId,{approved:true,revision:d.revision,policyHash:d.policyHash,chunks:{[d.id]:d.contentHash}}]));
 return {documents,registry};
}
