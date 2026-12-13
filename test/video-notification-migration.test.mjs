import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fixture,who} from './support/appointment-fixture.mjs';
const migration=fs.readFileSync(new URL('../migrations/0013_video_notifications.sql',import.meta.url),'utf8');
function migrate(f){f.sqlite.exec('BEGIN');try{f.sqlite.exec(migration);f.sqlite.exec('COMMIT');}catch(error){f.sqlite.exec('ROLLBACK');throw error;}}
async function video(t,{beforeMigration=false}={}){
 const f=await fixture(t,{videoNotifications:false});if(!beforeMigration)migrate(f);
 const slot=await f.slot({kind:'video'});const appointment=await f.accounts.bookAppointment(who('patient'),f.input(slot.id));f.setNow(appointment.startsAt);
 return {...f,appointment};
}
const request={confirmRequest:true,requestId:'synthetic-video-request'};
const rows=f=>f.sqlite.prepare('SELECT e.id,e.kind,n.account_id,n.read_at FROM notification_events e JOIN notification_recipients n ON n.event_id=e.id WHERE e.kind IN (\'video_requested\',\'video_admitted\') ORDER BY e.id,n.account_id').all();
test('rebuild preserves existing IDs/read state, recipient FKs and deleted-row high-water marks',async t=>{
 const f=await fixture(t,{videoNotifications:false});const first=await f.accounts.bookAppointment(who('patient'),f.input((await f.slot()).id));
 const inbox=await f.accounts.getMyNotifications(who('patient'));await f.accounts.markMyNotificationRead(who('patient'),inbox.notifications[0].id,{confirmRead:true});
 const second=await f.accounts.bookAppointment(who('second'),f.input((await f.slot({startsAt:f.now()+7200000})).id));
 const removed=f.sqlite.prepare('SELECT id FROM notification_events WHERE appointment_id=?').get(second.id).id;
 f.sqlite.prepare('DELETE FROM notification_recipients WHERE event_id=?').run(removed);f.sqlite.prepare('DELETE FROM notification_events WHERE id=?').run(removed);
 const beforeEvents=f.sqlite.prepare('SELECT * FROM notification_events ORDER BY id').all();const beforeRecipients=f.sqlite.prepare('SELECT * FROM notification_recipients ORDER BY id').all();
 const sequence=Object.fromEntries(f.sqlite.prepare("SELECT name,seq FROM sqlite_sequence WHERE name IN ('notification_events','notification_recipients')").all().map(r=>[r.name,r.seq]));
 migrate(f);
 assert.deepEqual(f.sqlite.prepare('SELECT id,appointment_id,clinic_id,kind,occurred_at FROM notification_events ORDER BY id').all(),beforeEvents);
 assert.deepEqual(f.sqlite.prepare('SELECT * FROM notification_recipients ORDER BY id').all(),beforeRecipients);
 assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 const third=await f.accounts.bookAppointment(who('second'),f.input((await f.slot({startsAt:f.now()+10800000})).id));
 const event=f.sqlite.prepare('SELECT id FROM notification_events WHERE appointment_id=?').get(third.id);assert.ok(event.id>sequence.notification_events);
 const recipients=f.sqlite.prepare('SELECT id FROM notification_recipients WHERE event_id=?').all(event.id);assert.ok(recipients.every(r=>r.id>sequence.notification_recipients));
 assert.equal((await f.accounts.getMyNotifications(who('patient'))).notifications[0].appointmentId,first.id);
});
test('new video requests notify only the assigned clinician once, with patient-only admission readiness',async t=>{
 const f=await video(t);const waiting=await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,request);
 await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,request);
 assert.deepEqual(rows(f).map(r=>[r.kind,r.account_id]),[['video_requested',f.users.doc.id]]);
 const input={confirmAdmission:true,epoch:waiting.epoch,requestId:'synthetic-video-admit'};
 await f.accounts.admitVideoConsultation(who('doc'),f.clinic.clinicId,f.appointment.id,input);
 await f.accounts.admitVideoConsultation(who('doc'),f.clinic.clinicId,f.appointment.id,input);
 assert.deepEqual(rows(f).map(r=>[r.kind,r.account_id]),[['video_requested',f.users.doc.id],['video_admitted',f.users.patient.id]]);
 assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM notification_events WHERE kind='consultation_started'").get().count,0);
 assert.deepEqual(f.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('a later video request has its own event, while retries cannot duplicate either session event',async t=>{
 const f=await video(t);const first=await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,request);
 await f.accounts.endVideoConsultation(who('patient'),first.sessionId,{epoch:first.epoch,confirmEnd:true});
 const second=await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,{...request,requestId:'another-video-request'});
 assert.notEqual(first.sessionId,second.sessionId);assert.equal(rows(f).length,2);
 assert.equal(f.sqlite.prepare("SELECT COUNT(DISTINCT video_session_id) AS count FROM notification_events WHERE kind='video_requested'").get().count,2);
});
test('migration never invents historical call requests; later admission creates only actual new readiness',async t=>{
 const f=await video(t,{beforeMigration:true});const waiting=await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,request);
 migrate(f);assert.deepEqual(rows(f),[]);
 await f.accounts.admitVideoConsultation(who('doc'),f.clinic.clinicId,f.appointment.id,{confirmAdmission:true,epoch:waiting.epoch,requestId:'synthetic-video-admit'});
 assert.deepEqual(rows(f).map(r=>[r.kind,r.account_id]),[['video_admitted',f.users.patient.id]]);
});
test('malformed room/event combinations fail and acknowledgement/event immutability survives rebuild',async t=>{
 const f=await video(t);await f.accounts.requestVideoConsultation(who('patient'),f.appointment.id,request);
 const event=rows(f)[0];assert.throws(()=>f.sqlite.prepare('UPDATE notification_events SET occurred_at=occurred_at+1 WHERE id=?').run(event.id),/notification_event_immutable/);
 assert.throws(()=>f.sqlite.prepare("INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)VALUES(?,?,'video_requested',?)").run(f.appointment.id,f.clinic.clinicId,f.now()),/CHECK/);
 assert.throws(()=>f.sqlite.prepare("INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at,video_session_id)VALUES(?,?,'video_admitted',?,'missing-session')").run(f.appointment.id,f.clinic.clinicId,f.now()),/video_notification_conflict/);
});
