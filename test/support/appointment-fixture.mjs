import assert from "node:assert/strict";
import { sqliteD1 } from "./sqlite-d1.mjs";
import { d1Accounts } from "../../src/features/accounts/d1-accounts.mjs";
import { publicAvailability } from "../../src/features/availability/d1-availability.mjs";
export const who = (uid = "owner") => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
  name: "PRIVATE " + uid,
});
export const profile = {
  name: "Synthetic public clinic",
  nameAr: "عيادة تجريبية",
  specialty: "General medicine",
  specialtyAr: "طب عام",
  location: "Synthetic city",
  locationAr: "مدينة تجريبية",
  description: "",
  descriptionAr: "",
  publicPhone: "",
  publicEmail: "desk@example.invalid",
};
export const rejects = (action, code) =>
  assert.rejects(action, (error) => error.code === code);
export async function fixture(t, { videoNotifications = true, officeIntake = true } = {}) {
  const db = sqliteD1([
    "migrations/0001_product_events.sql",
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0004_staff_invitations.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
    "migrations/0007_patient_appointments.sql",
    "migrations/0008_clinic_arrival.sql",
    "migrations/0010_clinic_consultations.sql",
    "migrations/0011_notification_inbox.sql",
    "migrations/0012_video_consultations.sql",
    ...(officeIntake ? ["migrations/0023_office_intake.sql", "migrations/0024_office_appointments.sql", "migrations/0025_clinic_queue_controls.sql"] : []),
    ...(videoNotifications ? ["migrations/0013_video_notifications.sql"] : []),
  ]);
  t.after(db.close);
  let stamp = 1800000000000,
    counter = 0;
  const accounts = d1Accounts(db.database, { now: () => stamp }),
    users = {};
  for (const uid of [
    "owner",
    "doc",
    "patient",
    "second",
    "reception",
    "otherOwner",
  ])
    users[uid] = (await accounts.createSession(who(uid))).user;
  const clinic = await accounts.createClinic(who(), {
    name: "PRIVATE workspace",
    timezone: "Africa/Cairo",
    requestId: "synthetic-clinic-request",
  });
  for (const [uid, role] of [
    ["doc", "practitioner"],
    ["reception", "receptionist"],
  ])
    db.sqlite
      .prepare(
        "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,?,0)",
      )
      .run(clinic.clinicId, users[uid].id, role);
  await accounts.updateClinicDirectorySettings(who(), clinic.clinicId, {
    published: true,
    profile,
    confirmPublic: true,
  });
  const slot = (extra = {}) =>
    accounts.createSlot(who(), clinic.clinicId, {
      practitionerId: users.doc.id,
      publicName: "Synthetic clinician",
      publicNameAr: "ممارس تجريبي",
      startsAt: stamp + 3600000,
      durationMinutes: 30,
      kind: "clinic",
      confirmPublic: true,
      requestId: "synthetic-slot-request-" + ++counter,
      ...extra,
    });
  const input = (id, extra = {}) => ({
    slotId: id,
    patientName: "Synthetic patient",
    patientPhone: "+12025550100",
    confirmClinicAccess: true,
    requestId: "synthetic-booking-request-" + ++counter,
    ...extra,
  });
  return {
    ...db,
    accounts,
    users,
    clinic,
    slot,
    input,
    now: () => stamp,
    setNow: (value) => (stamp = value),
    availability: publicAvailability(db.database, { now: () => stamp }),
  };
}
export function beforeRun(f, starts, action) {
  const prepare = f.database.prepare;
  let applied = false;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          run: async () => {
            if (!applied && sql.startsWith(starts)) {
              applied = true;
              await action();
            }
            return bound.run();
          },
        };
      },
    };
  };
}
