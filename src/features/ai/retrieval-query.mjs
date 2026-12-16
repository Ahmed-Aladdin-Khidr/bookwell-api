/** Host-owned topic queries. Raw messages never enter provider/retrieval context.
 * Arabic terms match reviewed Arabic source vocabulary; no model language call.
 */
export function publicKnowledgeQuery(intent,language){
 if(!['en','ar'].includes(language))throw TypeError('invalid_retrieval_language');
 const terms={
  installation:{en:'iPhone install Android app',ar:'تطبيق تثبيت Android iPhone'},
  notifications:{en:'push notifications permission delivery',ar:'الإشعارات الإذن دعم'},
  privacy:{en:'current provider privacy data',ar:'المزود الخصوصية بيانات'},
  deferred:{en:'Calendly on-demand deferred features',ar:'كالندلي الاستشارات الفورية المؤجلة'},
  separation:{en:'real clinic records fictional studio sample rules',ar:'سجلات العيادات الحقيقية الاستوديو الوهمي'},
  booking:{en:'clinic booking appointment access',ar:'حجز موعد العيادة السجلات'},
 };
 return (terms[intent.topic]||terms.booking)[language];
}
