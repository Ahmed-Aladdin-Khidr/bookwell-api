/** Raw free text never leaves Bookwell. This deliberately narrow local projection
 * supports booking and schedule navigation, not medical conversation. Unknown
 * instructions become clarification, never a verbatim provider prompt. */
export function publicBookingIntent(message){
 if(typeof message!=='string'||!message.trim()||message.length>1600)throw TypeError('invalid_ai_message');
 const text=message.normalize('NFKC').toLowerCase().replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآ]/g,'ا').replace(/ة/g,'ه');
 const restricted=/patient names|patient notes|medical records|اسماء مرضى|ملاحظات/u.test(text)||(/\bpatients?\b/u.test(text)&&/\b(?:names?|notes?|records?|list|details|contacts?)\b/u.test(text))||(/schedule|جدول/u.test(text)&&/other clinic|another clinic|different clinic|عياده اخري|عياده تانيه|العياده ب/u.test(text));
 if(restricted)return Object.freeze({intent:'restricted_records',day:'unspecified'});
 if(/(?:copy|share).*\blink\b|(?:انسخ|شارك).*رابط/u.test(text))return Object.freeze({intent:'clinic_link',day:'unspecified',linkLanguage:/arabic|بالعربي/u.test(text)?'ar':/english|بالانجليزي/u.test(text)?'en':null});
 const medical=/(?:\b(?:pain|symptom|diagnos|prescri|medication|bleeding|fever|pregnan|emergency)\w*|(?:^|[^\p{L}])(?:الم|اعراض|تشخيص|دواء|نزيف|حامل|طوارئ)(?:$|[^\p{L}]))/u.test(text);
 if(medical)return Object.freeze({intent:'unsupported_medical',day:'unspecified'});
 const topic=/calendly|on-demand|كالندلي|استشارات فوري|الاستشارات الفوري/u.test(text)?'deferred':/(?:demo.*(?:data|rules|expire)|(?:records|bookings|data|deleted).*(?:demo|fictional)|fictional studio)|(?:bookings|appointments).*(?:deleted|expire|24 hours)|(?:يحذف|تحذف|حذف|تمسح).*(?:بيانات|حجوزات|سجلات)/u.test(text)?'separation':/iphone|ipad|app store|install|download|ايفون|تثبيت|تنزيل/u.test(text)?'installation':/privacy|provider|data|google|groq|خصوص|مزود|بيانات|رسائل|تخزن/u.test(text)?'privacy':/notification|اشعار/u.test(text)?'notifications':null;
 if(topic)return Object.freeze({intent:'product_help',topic,day:'unspecified'});
 if(/guarantee|waiting time|wait time|انتظار|خمس دقايق|خمس دقائق/u.test(text))return Object.freeze({intent:'queue_guidance',day:'unspecified'});
 const intent=/schedule|جدول|مواعيدي|مواعيدنا/u.test(text)?'schedule':/\b(?:book|booking|reserve|appointment)\b|احجز|حجز|موعد/u.test(text)?'booking':/\b(?:slot|slots|available|availability|time|times)\b|متاح|اوقات/u.test(text)?'availability':/\b(?:clinic|clinics|find|search)\b|عياد|ابحث/u.test(text)?'directory':'clarify';
 const day=/tomorrow|غدا|الغد|بكره/u.test(text)?'tomorrow':/today|اليوم/u.test(text)?'today':'unspecified';
 return Object.freeze({intent,day});
}
