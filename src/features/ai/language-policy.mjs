/** Local conservative EN/AR routing, not a general language classifier. UI locale
 * is never changed by message content. Ambiguous/unsupported text asks the user;
 * it is not exported to a provider just to identify its language. */
const english=new Set('hello hi yes please thanks thank book booking appointment appointments clinic clinics available availability time times tomorrow today help find show need want cancel reschedule install app iphone notifications privacy provider providers schedule slots slot how can what which where when does do is are i my me the a an for to on with'.split(' '));
const arabic=new Set('مرحبا اهلا نعم شكرا لو سمحت ممكن هل كيف اين متى اريد عايز عاوز محتاج احجز حجز موعد مواعيد العياده العيادات عياده بكره غدا اليوم الغد الوقت اوقات المتاحه متاح متاحه تطبيق التطبيق ايفون تثبيت اشعارات الخصوصيه مزود مزودين جدول اعرض ابحث الغاء تغيير لي في من علي الي و'.split(' '));
const neutral=new Set(['bookwell','android','ios','iphone','ipad','pwa','apk','google','gemini','groq','calendly','testflight','api','ai']);
const normal=s=>s.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/ة/g,'ه');
export function resolveConversationLanguage({message,preferredReplyLanguage=null,conversationLanguage=null}={}){
 if(typeof message!=='string'||!message.trim()||message.length>1600)throw new TypeError('invalid_language_input');
 for(const value of [preferredReplyLanguage,conversationLanguage])if(value!==null&&!['en','ar'].includes(value))throw new TypeError('invalid_language_preference');
 const words=normal(message).match(/\p{L}+/gu)||[],meaningful=words.filter(w=>!neutral.has(w));
 const en=meaningful.filter(w=>english.has(w)).length,ar=meaningful.filter(w=>arabic.has(w)).length;
 const arabicScript=meaningful.filter(w=>/\p{Script=Arabic}/u.test(w)).length;
 const otherScript=meaningful.some(w=>/[^\p{Script=Latin}\p{Script=Arabic}]/u.test(w));
 // Urdu/Persian-specific letters block a confident Arabic decision. Common
 // Arabic script alone is insufficient: require actual Arabic lexical evidence.
 const unsupportedArabic=meaningful.some(w=>/[پچژگکێیٹڈڑںھ]/u.test(w));
 let detected='ambiguous';
 if(!otherScript&&!unsupportedArabic){
  if(ar>0&&en>=2)detected='mixed';
  else if(ar>0&&arabicScript>0)detected='ar';
  else if(en>=2||(meaningful.length===1&&en===1))detected='en';
 }
 const replyLanguage=preferredReplyLanguage||(detected==='en'||detected==='ar'?detected:null)||(detected==='mixed'?conversationLanguage:null)||(meaningful.length===0?conversationLanguage:null);
 return Object.freeze({detected,replyLanguage,requiresLanguageChoice:replyLanguage===null,reason:preferredReplyLanguage?'explicit_preference':replyLanguage===null?'clarify_language':detected==='ambiguous'?'conversation_context':'local_lexical_evidence',uiLocaleChanged:false,providerCalls:0});
}
