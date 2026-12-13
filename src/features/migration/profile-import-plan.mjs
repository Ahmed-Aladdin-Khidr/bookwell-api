import { createHash } from 'node:crypto';

const fail = () => { throw new Error('profile_migration_review_required'); };
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
const text = (value, max) => typeof value === 'string' && Array.from(value).length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
const positive = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
const digest = value => createHash('sha256').update(value).digest('hex');

/** Offline preparation only. No database, provider calls, logging or activation. */
export function prepareProfileImport(snapshotText, providerUids) {
 if (typeof snapshotText !== 'string' || Buffer.byteLength(snapshotText) > 2097152) fail();
 let source; try { source = JSON.parse(snapshotText); } catch { fail(); }
 const counts = ['users','clinics','members','appointments','events','signals','invites'];
 if (!exact(source,['format','source','source_site','source_schema','firebase_project','identity_encoding','created_at','read_only','writes_frozen','migration_accepted','counts','profiles']) || source.format !== 1 || source.source !== 'bookwell-wordpress-profiles' || source.source_site !== 'https://booking.aladdinpop.com' || source.source_schema !== '3' || source.firebase_project !== 'bookwell-77703' || source.identity_encoding !== 'sha256-project-colon-uid' || source.read_only !== true || source.migration_accepted !== false || typeof source.writes_frozen !== 'boolean' || !Number.isSafeInteger(source.created_at) || source.created_at <= 0 || !exact(source.counts,counts) || !Object.values(source.counts).every(v=>Number.isSafeInteger(v)&&v>=0) || Object.entries(source.counts).some(([key,count])=>key!=='users'&&count!==0) || source.counts.users>500 || !Array.isArray(source.profiles) || source.profiles.length!==source.counts.users || !Array.isArray(providerUids) || providerUids.length>500) fail();
 const identities = new Map();
 for (const uid of providerUids) {
  if (!text(uid,128) || !uid || identities.has(digest(source.firebase_project+':'+uid))) fail();
  identities.set(digest(source.firebase_project+':'+uid),uid);
 }
 const ids = new Set(); const hashes = new Set();
 const accounts = source.profiles.map(profile=>{
  if (!exact(profile,['id','firebase_uid','email','name','phone','language','created_at']) || !positive(profile.id) || ids.has(profile.id) || typeof profile.firebase_uid!=='string' || !/^[a-f0-9]{64}$/.test(profile.firebase_uid) || hashes.has(profile.firebase_uid) || !identities.has(profile.firebase_uid) || !text(profile.email,200) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(profile.email) || !text(profile.name,100) || !text(profile.phone,30) || !['en','ar'].includes(profile.language) || !positive(profile.created_at)) fail();
  ids.add(profile.id); hashes.add(profile.firebase_uid);
  return {id:Number(profile.id),firebase_uid:identities.get(profile.firebase_uid),email:profile.email,name:profile.name,phone:profile.phone,language:profile.language};
 });
 if (identities.size!==accounts.length) fail();
 return {format:1,sourceSha256:digest(snapshotText),sourceSite:source.source_site,sourceSchema:source.source_schema,firebaseProject:source.firebase_project,sourceCreatedAt:source.created_at,sourceWritesFrozen:source.writes_frozen,accounts,sourceProfiles:source.profiles,activationAccepted:false};
}
