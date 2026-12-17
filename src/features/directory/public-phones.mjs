// Deliberate public clinic fields only. Never accept an account/patient profile.
export function normalizePublishedPhones(profile) {
  const result={...profile};
  if(Array.isArray(profile.additionalPublicPhones)) {
    const seen=new Set([profile.publicPhone.replace(/[^0-9]/g,'')]);
    result.additionalPublicPhones=profile.additionalPublicPhones.map(phone=>phone.trim()).filter(phone=>{
      const key=phone.replace(/[^0-9]/g,'');if(!key||seen.has(key))return false;seen.add(key);return true;
    });
  }
  return result;
}
