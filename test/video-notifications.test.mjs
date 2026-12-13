import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,who,rejects,beforeRun} from './support/appointment-fixture.mjs';
const request={confirmRequest:true,requestId:'synthetic-video-request'};
async function setup(t){const f=await fixture(t);const slot=await f.slot({kind:'video'});const appointment=await f.accounts.bookAppointment(who('patient'),f.input(slot.id));f.setNow(appointment.startsAt);const session=await f.accounts.requestVideoConsultation(who('patient'),appointment.id,request);return {...f,appointment,session};}
const videoItems=page=>page.notifications.filter(n=>n.kind.startsWith('video_'));
test('private video request/admission inbox respects exact recipient and has no call/join/contact payload',async t=>{
 const f=await setup(t);
 for(const actor of ['owner','patient','reception','second','otherOwner'])assert.deepEqual(videoItems(await f.accounts.getMyNotifications(who(actor))),[]);
 const clinician=videoItems(await f.accounts.getMyNotifications(who('doc')));assert.equal(clinician.length,1);assert.equal(clinician[0].kind,'video_requested');
 assert.deepEqual(Object.keys(clinician[0]).sort(),['id','kind','occurredAt','readAt','clinic','appointmentId'].sort());
 for(const forbidden of ['sessionId','joinUrl','PRIVATE patient','PRIVATE doc','@example.invalid','epoch','iceServers'])assert.equal(JSON.stringify(clinician).includes(forbidden),false);
 await f.accounts.admitVideoConsultation(who('doc'),f.clinic.clinicId,f.appointment.id,{confirmAdmission:true,epoch:f.session.epoch,requestId:'synthetic-video-admit'});
 const patient=videoItems(await f.accounts.getMyNotifications(who('patient')));assert.equal(patient.length,1);assert.equal(patient[0].kind,'video_admitted');
 for(const actor of ['owner','reception','second','otherOwner'])assert.deepEqual(videoItems(await f.accounts.getMyNotifications(who(actor))),[]);
 const read=await f.accounts.markMyNotificationRead(who('patient'),patient[0].id,{confirmRead:true});assert.equal(read.kind,'video_admitted');assert.equal(read.readAt,f.now());
 await rejects(()=>f.accounts.markMyNotificationRead(who('doc'),patient[0].id,{confirmRead:true}),'notification_not_found');
});
test('a clinician losing their professional role cannot retain call-request access through reception privileges',async t=>{
 const f=await setup(t);const item=videoItems(await f.accounts.getMyNotifications(who('doc')))[0];
 f.sqlite.prepare("UPDATE clinic_memberships SET role='receptionist' WHERE clinic_id=? AND account_id=?").run(f.clinic.clinicId,f.users.doc.id);
 assert.deepEqual(videoItems(await f.accounts.getMyNotifications(who('doc'))),[]);
 await rejects(()=>f.accounts.markMyNotificationRead(who('doc'),item.id,{confirmRead:true}),'notification_not_found');
 assert.equal(f.sqlite.prepare('SELECT read_at FROM notification_recipients WHERE id=?').get(item.id).read_at,null);
});
test('read acknowledgement rechecks video recipient authority atomically after a role-change race',async t=>{
 const f=await setup(t);const item=videoItems(await f.accounts.getMyNotifications(who('doc')))[0];
 beforeRun(f,'UPDATE notification_recipients SET read_at=',()=>f.sqlite.prepare("UPDATE clinic_memberships SET role='receptionist' WHERE clinic_id=? AND account_id=?").run(f.clinic.clinicId,f.users.doc.id));
 await rejects(()=>f.accounts.markMyNotificationRead(who('doc'),item.id,{confirmRead:true}),'notification_not_found');
 assert.equal(f.sqlite.prepare('SELECT read_at FROM notification_recipients WHERE id=?').get(item.id).read_at,null);
});
