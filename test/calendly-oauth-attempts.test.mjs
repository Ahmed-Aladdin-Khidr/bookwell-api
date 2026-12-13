import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './support/sqlite-d1.mjs';
import {d1CalendlyOAuthAttempts} from '../src/features/calendly/d1-oauth-attempts.mjs';
import {pkceChallenge} from '../src/features/calendly/oauth-security.mjs';
const migrations=['migrations/0002_accounts.sql','migrations/0003_clinic_workspaces.sql','migrations/0009_platform_administration.sql','migrations/0014_calendly_oauth_attempts.sql'];
function fixture(t){
 const db=sqliteD1(migrations);t.after(db.close);let time=1000;
 db.sqlite.exec(`INSERT INTO accounts(id,firebase_uid,email) VALUES(1,'one','one@example.invalid'),(2,'two','two@example.invalid');INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone) VALUES(7,1,'synthetic-request','Synthetic clinic','synthetic-clinic','Africa/Cairo'),(8,1,'another-request','Another clinic','another-clinic','Africa/Cairo');INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(7,1,'practitioner',1),(7,2,'practitioner',0),(8,1,'practitioner',1);`);
 const assertActive=async identity=>{if(!identity.verified||db.sqlite.prepare('SELECT 1 FROM deleted_identities WHERE identity_hash=?').get(identity.hash))throw Error('revoked');return identity.hash;};
 const one={id:1,verified:true,hash:'a'.repeat(64)},two={id:2,verified:true,hash:'b'.repeat(64)};
 const options={readUser:async identity=>{await assertActive(identity);return {id:identity.id};},assertActive,clientId:'synthetic-client',secretKey:'ab'.repeat(32),now:()=>time};
 return {...db,one,two,options,service:d1CalendlyOAuthAttempts(db.database,options),advance:value=>time=value};
}
test('actual SQL atomically consumes once under concurrent callbacks, without storing raw state/verifier',async t=>{
 const f=fixture(t),attempt=await f.service.begin(f.one,7),url=new URL(attempt.authorizationUrl),state=url.searchParams.get('state');
 const stored=f.sqlite.prepare('SELECT * FROM calendly_oauth_attempts').get();assert.equal(JSON.stringify(stored).includes(state),false);
 const results=await Promise.allSettled([f.service.consume(f.one,7,state),f.service.consume(f.one,7,state)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);const {verifier}=results.find(r=>r.status==='fulfilled').value;
 assert.equal(await pkceChallenge(verifier),url.searchParams.get('code_challenge'));assert.equal(JSON.stringify(stored).includes(verifier),false);
 await assert.rejects(()=>f.service.consume(f.one,7,state));
});
test('wrong clinic/actor cannot burn a legitimate attempt; owner/reception rights do not grant clinician access',async t=>{
 const f=fixture(t),attempt=await f.service.begin(f.one,7),state=new URL(attempt.authorizationUrl).searchParams.get('state');
 await assert.rejects(()=>f.service.consume(f.one,8,state));await assert.rejects(()=>f.service.consume(f.two,7,state));
 f.sqlite.exec("UPDATE clinic_memberships SET role='receptionist' WHERE account_id=1 AND clinic_id=7");
 await assert.rejects(()=>f.service.consume(f.one,7,state));await assert.rejects(()=>f.service.begin(f.one,7));
 assert.equal(f.sqlite.prepare('SELECT consumed_at FROM calendly_oauth_attempts').get().consumed_at,null);
 f.sqlite.exec("UPDATE clinic_memberships SET role='practitioner' WHERE account_id=1 AND clinic_id=7");assert.ok((await f.service.consume(f.one,7,state)).verifier);
});
test('expiry boundary, paused clinic and deleted identity fail closed',async t=>{
 for(const scenario of ['expired','paused','deleted']){
  const f=fixture(t),a=await f.service.begin(f.one,7),state=new URL(a.authorizationUrl).searchParams.get('state');
  if(scenario==='expired')f.advance(a.expiresAt);
  if(scenario==='paused')f.sqlite.exec('UPDATE clinics SET platform_paused=1,moderation_version=moderation_version+1 WHERE id=7');
  if(scenario==='deleted')f.sqlite.prepare('INSERT INTO deleted_identities VALUES(?)').run(f.one.hash);
  await assert.rejects(()=>f.service.consume(f.one,7,state));
 }
});
test('five pending attempts across clinics cap is atomic and expired attempts no longer block',async t=>{
 const f=fixture(t),results=await Promise.allSettled(Array.from({length:6},(_,i)=>f.service.begin(f.one,i%2?7:8)));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,5);assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM calendly_oauth_attempts').get().n,5);
 f.advance(601000);assert.ok((await f.service.begin(f.one,7)).authorizationUrl);
});
test('role/deletion changes between reads and SQL prevent insertion/consumption',async t=>{
 for(const action of ['begin','consume'])for(const change of ['role','deleted']){
  const f=fixture(t);let state;
  if(action==='consume')state=new URL((await f.service.begin(f.one,7)).authorizationUrl).searchParams.get('state');
  let changed=false;
  const database={prepare:sql=>{
   if(!changed&&sql.startsWith(action==='begin'?'INSERT INTO calendly_oauth_attempts':'UPDATE calendly_oauth_attempts')){changed=true;if(change==='role')f.sqlite.exec("UPDATE clinic_memberships SET role='receptionist' WHERE account_id=1 AND clinic_id=7");else f.sqlite.prepare('INSERT INTO deleted_identities VALUES(?)').run(f.one.hash);}
   return f.database.prepare(sql);
  }};
  const service=d1CalendlyOAuthAttempts(database,f.options);
  await assert.rejects(()=>action==='begin'?service.begin(f.one,7):service.consume(f.one,7,state));
  const row=f.sqlite.prepare('SELECT consumed_at FROM calendly_oauth_attempts').get();assert.equal(action==='begin'?row:row.consumed_at,action==='begin'?undefined:null);
 }
});
