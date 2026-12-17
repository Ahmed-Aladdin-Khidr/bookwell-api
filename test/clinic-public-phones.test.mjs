import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,who,profile,rejects} from './support/appointment-fixture.mjs';
import {publicDirectory} from '../src/features/directory/d1-directory.mjs';
test('owner-published extra phones are visible publicly and retained in booking snapshots',async t=>{
 const f=await fixture(t),published={...profile,publicPhone:'+12025550100',additionalPublicPhones:['+12025550101','+12025550102']};
 await f.accounts.updateClinicDirectorySettings(who('owner'),f.clinic.clinicId,{published:true,profile:published,confirmPublic:true});
 const visible=await publicDirectory(f.database).get(f.clinic.slug);assert.deepEqual(visible.profile.additionalPublicPhones,published.additionalPublicPhones);
 const slot=await f.slot(),booked=await f.accounts.bookAppointment(who('patient'),f.input(slot.id));assert.deepEqual(booked.clinic.additionalPublicPhones,published.additionalPublicPhones);
 await f.accounts.updateClinicDirectorySettings(who('owner'),f.clinic.clinicId,{published:true,profile:{...published,additionalPublicPhones:[]},confirmPublic:true});
 assert.deepEqual((await f.accounts.getMyAppointment(who('patient'),booked.id)).clinic.additionalPublicPhones,published.additionalPublicPhones);
 assert.deepEqual((await publicDirectory(f.database).get(f.clinic.slug)).profile.additionalPublicPhones,[]);
});
test('older profile writes preserve extra numbers atomically and normalized duplicates are hidden',async t=>{
 const f=await fixture(t),input={...profile,publicPhone:'+12025550100',additionalPublicPhones:['+1 (202) 555-0100','+12025550101','+1 (202) 555-0101']};
 const saved=await f.accounts.updateClinicDirectorySettings(who(),f.clinic.clinicId,{published:true,profile:input,confirmPublic:true});assert.deepEqual(saved.profile.additionalPublicPhones,['+12025550101']);
 await f.accounts.updateClinicDirectorySettings(who(),f.clinic.clinicId,{published:true,profile:{...profile,name:'Edited by older client',publicPhone:'+12025550101'},confirmPublic:true});
 const read=await publicDirectory(f.database).get(f.clinic.slug);assert.equal(read.profile.publicPhone,'+12025550101');assert.deepEqual(read.profile.additionalPublicPhones,[]);
 // Restore extras, then an older write which does not mention phone arrays must preserve them.
 await f.accounts.updateClinicDirectorySettings(who(),f.clinic.clinicId,{published:true,profile:{...profile,additionalPublicPhones:['+12025550102']},confirmPublic:true});
 const old=await f.accounts.updateClinicDirectorySettings(who(),f.clinic.clinicId,{published:true,profile:{...profile,name:'Older client edit'},confirmPublic:true});assert.deepEqual(old.profile.additionalPublicPhones,['+12025550102']);
});
test('only owner publication fields can expose phone arrays; private staff and patient phones never populate them',async t=>{
 const f=await fixture(t);f.sqlite.prepare('UPDATE accounts SET phone=? WHERE id=?').run('+12025550999',f.users.owner.id);
 for(const uid of ['reception','doc','patient','otherOwner'])await rejects(()=>f.accounts.updateClinicDirectorySettings(who(uid),f.clinic.clinicId,{published:true,profile:{...profile,additionalPublicPhones:['+12025550101']},confirmPublic:true}),'owner_required');
 assert.equal(JSON.stringify(await publicDirectory(f.database).get(f.clinic.slug)).includes('+12025550999'),false);
 await f.accounts.updateClinicDirectorySettings(who(),f.clinic.clinicId,{published:false});await rejects(()=>publicDirectory(f.database).get(f.clinic.slug),'clinic_not_found');
});
