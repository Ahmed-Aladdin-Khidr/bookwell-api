import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture, who, rejects } from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
async function setup(t) {
  const f = await fixture(t);
  const slot = await f.slot();
  const a = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  return { ...f, appointment: a };
}
test("private inbox has recipient-scoped bounded projections and immutable idempotent read state", async (t) => {
  const f = await setup(t),
    page = await f.accounts.getMyNotifications(who("patient"));
  assert.equal(page.unreadCount, 1);
  assert.equal(page.notifications.length, 1);
  assert.equal(page.notifications[0].kind, "appointment_booked");
  assert.equal(page.notifications[0].readAt, null);
  assert.equal(JSON.stringify(page).includes("PRIVATE patient"), false);
  const id = page.notifications[0].id;
  await rejects(
    () =>
      f.accounts.markMyNotificationRead(who("second"), id, {
        confirmRead: true,
      }),
    "notification_not_found",
  );
  await rejects(
    () =>
      f.accounts.markMyNotificationRead(who("patient"), id, {
        confirmRead: true,
        readAt: 1,
      }),
    "invalid_notification_read",
  );
  const first = await f.accounts.markMyNotificationRead(who("patient"), id, {
    confirmRead: true,
  });
  f.setNow(f.now() + 1000);
  const again = await f.accounts.markMyNotificationRead(who("patient"), id, {
    confirmRead: true,
  });
  assert.equal(again.readAt, first.readAt);
  assert.equal(
    (await f.accounts.getMyNotifications(who("patient"), { unreadOnly: true }))
      .notifications.length,
    0,
  );
  assert.equal(
    (await f.accounts.getMyNotifications(who("patient"))).unreadCount,
    0,
  );
});
test("inbox pagination uses canonical private cursors and unread totals across the full accessible inbox", async (t) => {
  const f = await setup(t);
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    f.appointment.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  const first = await f.accounts.getMyNotifications(who("patient"), {
    limit: 1,
  });
  assert.equal(first.unreadCount, 2);
  assert.ok(first.nextAfter);
  const next = await f.accounts.getMyNotifications(who("patient"), {
    limit: 1,
    after: first.nextAfter,
  });
  assert.equal(next.notifications.length, 1);
  assert.notEqual(next.notifications[0].id, first.notifications[0].id);
  assert.equal(next.nextAfter, null);
  for (const options of [
    { limit: 0 },
    { limit: 51 },
    { limit: "01" },
    { unreadOnly: "yes" },
    { after: "bad" },
    { patientId: 7 },
  ])
    await rejects(
      () => f.accounts.getMyNotifications(who("patient"), options),
      "invalid_pagination",
    );
});
test("offboarding and patient tombstones remove both notification rows and unread counts", async (t) => {
  const f = await setup(t);
  assert.equal(
    (await f.accounts.getMyNotifications(who("doc"))).unreadCount,
    1,
  );
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(f.clinic.clinicId, f.users.doc.id);
  assert.equal(
    (await f.accounts.getMyNotifications(who("doc"))).unreadCount,
    0,
  );
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
    .run(await identityHash("patient"));
  assert.equal(
    (await f.accounts.getMyNotifications(who("reception"))).unreadCount,
    0,
  );
  assert.equal(
    (await f.accounts.getMyNotifications(who("reception"))).notifications
      .length,
    0,
  );
});
function afterInboxRead(f, action) {
  const prepare = f.database.prepare;
  let fired = false;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...args) => {
        const bound = statement.bind(...args);
        return {
          ...bound,
          all: async () => {
            const result = await bound.all();
            if (!fired && sql.startsWith("WITH accessible")) {
              fired = true;
              await action();
            }
            return result;
          },
        };
      },
    };
  };
}
test("staff offboarding after the consistent read discards already-read inbox rows", async (t) => {
  const f = await setup(t);
  afterInboxRead(f, () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(f.clinic.clinicId, f.users.reception.id),
  );
  await rejects(
    () => f.accounts.getMyNotifications(who("reception")),
    "notification_access_changed",
  );
});
test("clinician assignment removed after the read cannot return a previously accessible notification", async (t) => {
  const f = await setup(t);
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,'practitioner',0)",
    )
    .run(f.clinic.clinicId, f.users.otherOwner.id);
  afterInboxRead(f, () =>
    f.sqlite
      .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
      .run(f.users.otherOwner.id, f.appointment.slotId),
  );
  await rejects(
    () => f.accounts.getMyNotifications(who("doc")),
    "notification_access_changed",
  );
});
test("private patient care inbox persists after public withdrawal", async (t) => {
  const f = await setup(t);
  f.sqlite
    .prepare(
      "UPDATE clinics SET directory_visible=0,platform_paused=1 WHERE id=?",
    )
    .run(f.clinic.clinicId);
  assert.equal(
    (await f.accounts.getMyNotifications(who("patient"))).notifications.length,
    1,
  );
});
