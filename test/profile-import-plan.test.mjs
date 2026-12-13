import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareProfileImport} from '../src/features/migration/profile-import-plan.mjs';
const uid='synthetic-provider-uid';
const fixture=()=>({format:1,source:'bookwell-wordpress-profiles',source_site:'https://booking.aladdinpop.com',source_schema:'3',firebase_project:'bookwell-77703',identity_encoding:'sha256-project-colon-uid',created_at:123,read_only:true,writes_frozen:false,migration_accepted:false,counts:{users:1,clinics:0,members:0,appointments:0,events:0,signals:0,invites:0},profiles:[{id:'7',firebase_uid:createHash('sha256').update('bookwell-77703:'+uid).digest('hex'),email:'qa@example.invalid',name:'اسم تجريبي',phone:'',language:'ar',created_at:'100'}]});
test('maps only the exact project/UID hash, preserves source evidence and never approves activation',()=>{
 const source=fixture(); const original=JSON.stringify(source); const plan=prepareProfileImport(original,[uid]);
 assert.deepEqual(plan.accounts,[{id:7,firebase_uid:uid,email:'qa@example.invalid',name:'اسم تجريبي',phone:'',language:'ar'}]);
 assert.deepEqual(plan.sourceProfiles,source.profiles); assert.equal(plan.sourceWritesFrozen,false);assert.equal(plan.activationAccepted,false);
 assert.equal(plan.sourceSha256,createHash('sha256').update(original).digest('hex')); assert.equal(JSON.stringify(source),original);
});
test('email does not resolve a missing UID and unrelated or duplicate UID maps are rejected',()=>{
 for(const uids of [[],['qa@example.invalid'],['other'],[uid,uid],[uid,'extra']]) assert.throws(()=>prepareProfileImport(JSON.stringify(fixture()),uids),{message:'profile_migration_review_required'});
});
test('clinical rows, duplicate source identities, unknown provenance and incomplete projections fail closed',()=>{
 for(const change of [s=>s.counts.clinics=1,s=>s.firebase_project='other-project',s=>s.identity_encoding='raw-uid',s=>s.source_site='https://example.invalid',s=>s.source_schema='4',s=>s.profiles[0].language='xx',s=>s.profiles[0].id='9007199254740992',s=>s.profiles[0].created_at='0',s=>s.counts.users=0,s=>s.profiles[0].extra='ignored?',s=>{s.profiles.push({...s.profiles[0]});s.counts.users=2;},s=>s.migration_accepted=true]) {
  const source=fixture();change(source);assert.throws(()=>prepareProfileImport(JSON.stringify(source),[uid]),{message:'profile_migration_review_required'});
 }
});
test('parse errors never include source personal data',()=>{
 assert.throws(()=>prepareProfileImport('private invalid personal payload',[uid]),{message:'profile_migration_review_required'});
});

test('private CLI writes an immutable local bundle and rejects public-mode inputs and overwrite', async()=>{
 const fs=await import('node:fs');const os=await import('node:os');const path=await import('node:path');
 const {prepareFiles}=await import('../tools/prepare-profile-import.mjs');
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'bookwell-profile-plan-'));
 try{
  const source=path.join(directory,'source.json');const uids=path.join(directory,'uids.json');const output=path.join(directory,'prepared');
  fs.writeFileSync(source,JSON.stringify(fixture()),{mode:0o600});fs.writeFileSync(uids,JSON.stringify([uid]),{mode:0o600});
  const receipt=prepareFiles(source,uids,output);assert.equal(receipt.profiles,1);assert.equal(receipt.databaseWrites,0);
  assert.equal(fs.statSync(path.join(output,'private-profile-import-plan.json')).mode&0o777,0o600);
  assert.equal(fs.statSync(output).mode&0o777,0o700);
  assert.throws(()=>prepareFiles(source,uids,output),{message:'private_new_output_required'});
  fs.chmodSync(source,0o644);assert.throws(()=>prepareFiles(source,uids,path.join(directory,'unsafe')),{message:'private_input_required'});
  assert.equal(fs.existsSync(path.join(directory,'unsafe')),false);
  const link=path.join(directory,'link.json');fs.symlinkSync(uids,link);assert.throws(()=>prepareFiles(link,uids,path.join(directory,'symlink')),{message:'private_input_required'});
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

test('prepared identity and Arabic fields round-trip through the real account adapter; rehearsal rolls back',async t=>{
 const {sqliteD1}=await import('./support/sqlite-d1.mjs');
 const {d1Accounts}=await import('../src/features/accounts/d1-accounts.mjs');
 const db=sqliteD1(['migrations/0002_accounts.sql','migrations/0003_clinic_workspaces.sql','migrations/0009_platform_administration.sql']);t.after(db.close);
 const plan=prepareProfileImport(JSON.stringify(fixture()),[uid]);
 db.sqlite.exec('BEGIN');
 try{
  const row=plan.accounts[0];db.sqlite.prepare('INSERT INTO accounts(id,firebase_uid,email,name,phone,language) VALUES(?,?,?,?,?,?)').run(row.id,row.firebase_uid,row.email,row.name,row.phone,row.language);
  const accounts=d1Accounts(db.database);const identity={uid,email:row.email,emailVerified:true};
  const result=await accounts.getAccount(identity);
  assert.equal(result.user.id,7);assert.equal(result.user.name,'اسم تجريبي');assert.equal(result.user.language,'ar');
  assert.equal((await accounts.createSession(identity)).user.id,7);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM accounts').get().count,1);
  await assert.rejects(()=>accounts.getAccount({...identity,uid:'wrong-user'}),error=>error.code==='account_not_found');
 }finally{db.sqlite.exec('ROLLBACK');}
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM accounts').get().count,0);
});
