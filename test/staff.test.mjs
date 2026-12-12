import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
const who = (uid = "owner") => ({
  uid,
  email:
    uid === "recipient" || uid === "twin"
      ? "staff@example.invalid"
      : uid + "@example.invalid",
  emailVerified: true,
  name: "Synthetic " + uid,
});
const payload = (
  requestId = "synthetic-invite-0001",
  role = "receptionist",
) => ({ email: "staff@example.invalid", role, requestId });
async function fixture(t, { key = "s".repeat(43) } = {}) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0004_staff_invitations.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
    "migrations/0007_patient_appointments.sql",
    "migrations/0008_clinic_arrival.sql",
    "migrations/0010_clinic_consultations.sql",
  ]);
  t.after(db.close);
  let time = 1800000000000;
  const accounts = d1Accounts(db.database, {
    invitationKey: key,
    now: () => time,
  });
  const users = {};
  for (const uid of ["owner", "recipient", "other", "twin"])
    users[uid] = (await accounts.createSession(who(uid))).user;
  const clinic = await accounts.createClinic(who(), {
    name: "Synthetic clinic",
    timezone: "UTC",
    requestId: "synthetic-clinic-0001",
  });
  return { ...db, accounts, users, clinic, setTime: (value) => (time = value) };
}
const rejectCode = (operation, code) =>
  assert.rejects(operation, (error) => error.code === code);
test("creation is replay-safe, email-normalized and stores no plaintext token", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t);
  const [first, second] = await Promise.all([
    accounts.createInvitation(who(), clinic.clinicId, {
      ...payload(),
      email: "STAFF@example.invalid",
    }),
    accounts.createInvitation(who(), clinic.clinicId, payload()),
  ]);
  assert.equal(first.token.length, 43);
  assert.equal(first.token, second.token);
  assert.deepEqual(first.invitation, second.invitation);
  assert.equal(first.invitation.expiresAt, 1800000000000 + 72 * 3600000);
  const rows = sqlite.prepare("SELECT * FROM staff_invitations").all();
  assert.equal(rows.length, 1);
  assert.equal(JSON.stringify(rows).includes(first.token), false);
  assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
  const listed = await accounts.getInvitations(who(), clinic.clinicId);
  assert.equal(JSON.stringify(listed).includes(first.token), false);
  assert.deepEqual(Object.keys(listed.invitations[0]).sort(), [
    "email",
    "expiresAt",
    "id",
    "role",
    "status",
  ]);
  await rejectCode(
    () =>
      accounts.createInvitation(
        who(),
        clinic.clinicId,
        payload(undefined, "practitioner"),
      ),
    "idempotency_conflict",
  );
});
test("only clinic owners administer invitations and staff, independently of other clinic ownership", async (t) => {
  const { accounts, clinic } = await fixture(t);
  await accounts.createClinic(who("other"), {
    name: "Other clinic",
    timezone: "UTC",
    requestId: "synthetic-clinic-0002",
  });
  for (const identity of [who("recipient"), who("other")])
    for (const operation of [
      () => accounts.getStaff(identity, clinic.clinicId),
      () => accounts.getInvitations(identity, clinic.clinicId),
      () => accounts.createInvitation(identity, clinic.clinicId, payload()),
      () =>
        accounts.revokeInvitation(
          identity,
          clinic.clinicId,
          crypto.randomUUID(),
        ),
      () => accounts.removeStaff(identity, clinic.clinicId, 1),
    ])
      await rejectCode(operation, "owner_required");
});
test("acceptance binds verified email and creates no owner privilege or other-tenant membership", async (t) => {
  const { accounts, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  await rejectCode(
    () => accounts.acceptInvitation(who("other"), { token: created.token }),
    "invitation_unavailable",
  );
  const member = await accounts.acceptInvitation(who("recipient"), {
    token: created.token,
  });
  assert.equal(member.isOwner, false);
  assert.equal(member.role, "receptionist");
  assert.equal(member.clinicId, clinic.clinicId);
  assert.equal((await accounts.getAccount(who("other"))).clinics.length, 0);
  await rejectCode(
    () => accounts.getStaff(who("recipient"), clinic.clinicId),
    "owner_required",
  );
});
test("matching-email identities cannot both redeem one invitation", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  const outcomes = await Promise.allSettled([
    accounts.acceptInvitation(who("recipient"), { token: created.token }),
    accounts.acceptInvitation(who("twin"), { token: created.token }),
  ]);
  assert.equal(
    outcomes.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    outcomes.filter((result) => result.status === "rejected").length,
    1,
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT COUNT(*) n FROM clinic_memberships WHERE clinic_id=? AND is_owner=0",
      )
      .get(clinic.clinicId).n,
    1,
  );
});
test("concurrent replay cannot override a subsequently accepted role", async (t) => {
  const { accounts, clinic } = await fixture(t);
  const first = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-0001", "practitioner"),
  );
  const second = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-0002", "receptionist"),
  );
  await Promise.all([
    accounts.acceptInvitation(who("recipient"), { token: first.token }),
    accounts.acceptInvitation(who("recipient"), { token: second.token }),
    accounts.acceptInvitation(who("recipient"), { token: first.token }),
  ]);
  assert.equal(
    (await accounts.getAccount(who("recipient"))).clinics[0].role,
    "receptionist",
  );
  assert.equal(
    (await accounts.acceptInvitation(who("recipient"), { token: first.token }))
      .role,
    "receptionist",
  );
});
test("accepting an older invitation after a newer one cannot change the newer role", async (t) => {
  const { accounts, clinic } = await fixture(t);
  const older = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-older", "practitioner"),
  );
  const newer = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-newer", "receptionist"),
  );
  await accounts.acceptInvitation(who("recipient"), { token: newer.token });
  const result = await accounts.acceptInvitation(who("recipient"), {
    token: older.token,
  });
  assert.equal(result.role, "receptionist");
  assert.equal(
    (await accounts.getAccount(who("recipient"))).clinics[0].role,
    "receptionist",
  );
});
test("offboarding revokes accepted and pending links without deleting accounts or other clinics", async (t) => {
  const { accounts, users, clinic } = await fixture(t);
  const accepted = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  await accounts.acceptInvitation(who("recipient"), { token: accepted.token });
  const pending = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-0002", "practitioner"),
  );
  const own = await accounts.createClinic(who("recipient"), {
    name: "Separate clinic",
    timezone: "UTC",
    requestId: "synthetic-clinic-0003",
  });
  await accounts.removeStaff(who(), clinic.clinicId, users.recipient.id);
  for (const invite of [accepted, pending])
    await rejectCode(
      () =>
        accounts.acceptInvitation(who("recipient"), { token: invite.token }),
      "invitation_unavailable",
    );
  assert.deepEqual(
    (await accounts.getAccount(who("recipient"))).clinics.map(
      (clinic) => clinic.clinicId,
    ),
    [own.clinicId],
  );
  assert.equal(
    (await accounts.getAccount(who("recipient"))).user.id,
    users.recipient.id,
  );
  await rejectCode(
    () => accounts.removeStaff(who(), clinic.clinicId, users.owner.id),
    "owner_cannot_be_removed",
  );
});
test("accepted link cannot resurrect a separately removed membership", async (t) => {
  const { accounts, sqlite, users, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  await accounts.acceptInvitation(who("recipient"), { token: created.token });
  sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(clinic.clinicId, users.recipient.id);
  await rejectCode(
    () => accounts.acceptInvitation(who("recipient"), { token: created.token }),
    "invitation_unavailable",
  );
  assert.equal((await accounts.getAccount(who("recipient"))).clinics.length, 0);
});
test("expiry and revocation deny acceptance without extending token lifetime", async (t) => {
  const { accounts, clinic, setTime } = await fixture(t);
  const expired = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  setTime(expired.invitation.expiresAt);
  await rejectCode(
    () => accounts.acceptInvitation(who("recipient"), { token: expired.token }),
    "invitation_unavailable",
  );
  assert.equal(
    (await accounts.getInvitations(who(), clinic.clinicId)).invitations[0]
      .status,
    "expired",
  );
  await rejectCode(
    () => accounts.createInvitation(who(), clinic.clinicId, payload()),
    "invitation_unavailable",
  );
  const revoked = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-0002"),
  );
  await accounts.revokeInvitation(
    who(),
    clinic.clinicId,
    revoked.invitation.id,
  );
  await rejectCode(
    () => accounts.acceptInvitation(who("recipient"), { token: revoked.token }),
    "invitation_unavailable",
  );
});
test("failed acceptance transaction rolls back membership and invitation together", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  sqlite.exec(
    "CREATE TRIGGER reject_accept BEFORE UPDATE ON staff_invitations WHEN NEW.status='accepted' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;",
  );
  await assert.rejects(() =>
    accounts.acceptInvitation(who("recipient"), { token: created.token }),
  );
  assert.equal((await accounts.getAccount(who("recipient"))).clinics.length, 0);
  assert.equal(
    sqlite.prepare("SELECT status FROM staff_invitations").get().status,
    "pending",
  );
});
test("revoked issuer or recipient cannot accept a pending invitation", async (t) => {
  for (const uid of ["owner", "recipient"]) {
    const { accounts, sqlite, clinic } = await fixture(t);
    const created = await accounts.createInvitation(
      who(),
      clinic.clinicId,
      payload(),
    );
    sqlite
      .prepare("INSERT INTO deleted_identities(identity_hash) VALUES (?)")
      .run(await identityHash(uid));
    await rejectCode(
      () =>
        accounts.acceptInvitation(who("recipient"), { token: created.token }),
      uid === "owner" ? "invitation_unavailable" : "identity_revoked",
    );
    assert.equal(
      sqlite
        .prepare("SELECT COUNT(*) n FROM clinic_memberships WHERE is_owner=0")
        .get().n,
      0,
    );
  }
});
test("pagination is bounded and excludes patient membership and private tokens", async (t) => {
  const { accounts, sqlite, users, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  await accounts.acceptInvitation(who("recipient"), { token: created.token });
  sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES (?,?,'patient',0)",
    )
    .run(clinic.clinicId, users.other.id);
  const first = await accounts.getStaff(who(), clinic.clinicId, { limit: "1" }),
    second = await accounts.getStaff(who(), clinic.clinicId, {
      limit: "1",
      after: String(first.nextAfter),
    });
  assert.equal(first.members[0].isOwner, true);
  assert.equal(second.members[0].accountId, users.recipient.id);
  assert.equal(second.nextAfter, null);
  await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload("synthetic-invite-0002"),
  );
  const page = await accounts.getInvitations(who(), clinic.clinicId, {
    limit: 1,
  });
  const next = await accounts.getInvitations(who(), clinic.clinicId, {
    limit: 1,
    after: page.nextAfter,
  });
  assert.notEqual(page.invitations[0].id, next.invitations[0].id);
  assert.equal(next.nextAfter, null);
  for (const options of [{ limit: 0 }, { limit: 101 }, { after: "1 OR 1=1" }])
    await rejectCode(
      () => accounts.getStaff(who(), clinic.clinicId, options),
      "invalid_pagination",
    );
});
test("missing server key fails before invitation storage", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t, { key: null });
  await rejectCode(
    () => accounts.createInvitation(who(), clinic.clinicId, payload()),
    "service_not_ready",
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM staff_invitations").get().n,
    0,
  );
});
test("prohibited invitation fields fail before storage", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t);
  for (const extra of [
    { role: "owner" },
    { isOwner: true },
    { email: "owner@example.invalid" },
    { requestId: "short" },
  ])
    await rejectCode(
      () =>
        accounts.createInvitation(who(), clinic.clinicId, {
          ...payload(),
          ...extra,
        }),
      "invalid_invitation",
    );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM staff_invitations").get().n,
    0,
  );
});
test("routes share preflight methods, isolate owner authority and reject URL-carried invitation secrets", async (t) => {
  const { accounts, clinic } = await fixture(t);
  const handle = createApp({
    accounts,
    verifyIdentity: async (token) => who(token),
  });
  const send = (path, method, body, uid = "owner", extra = {}) =>
    handle(
      new Request("https://api.example.invalid/v1" + path, {
        method,
        headers: {
          authorization: "Bearer " + uid,
          "content-type": "application/json",
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
  const response = await send(
    "/clinics/" + clinic.clinicId + "/invitations",
    "POST",
    payload(),
  );
  assert.equal(response.status, 201);
  const created = await response.json();
  assert.equal(
    (
      await send(
        "/clinics/" + clinic.clinicId + "/staff",
        "GET",
        undefined,
        "recipient",
        { "x-role": "owner" },
      )
    ).status,
    403,
  );
  const preview = await send(
    "/invitations/preview",
    "POST",
    { token: created.token },
    "recipient",
  );
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).clinicName, "Synthetic clinic");
  assert.equal(preview.headers.get("cache-control"), "no-store");
  assert.equal(
    (await send("/invitations/preview", "GET", undefined, "recipient")).status,
    405,
  );
  assert.equal(
    (
      await send(
        "/invitations/preview?token=" + created.token,
        "POST",
        { token: created.token },
        "recipient",
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await send(
        "/invitations/preview",
        "POST",
        { token: created.token },
        "other",
      )
    ).status,
    404,
  );
  const accepted = await send(
    "/invitations/accept",
    "POST",
    { token: created.token },
    "recipient",
  );
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).isOwner, false);
  assert.equal(
    (
      await send(
        "/invitations/accept?token=" + created.token,
        "POST",
        { token: created.token },
        "recipient",
      )
    ).status,
    400,
  );
  assert.equal(
    (await send("/clinics/9007199254740992/staff", "GET")).status,
    404,
  );
  const preflight = await handle(
    new Request(
      "https://api.example.invalid/v1/clinics/" +
        clinic.clinicId +
        "/invitations/" +
        created.invitation.id,
      {
        method: "OPTIONS",
        headers: {
          origin: "https://booking.aladdinpop.com",
          "access-control-request-method": "DELETE",
          "access-control-request-headers": "Authorization",
        },
      },
    ),
  );
  assert.equal(preflight.status, 204);
});
test("recipient preview reveals the actual clinic without creating membership or accepting", async (t) => {
  const { accounts, sqlite, clinic } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  const before = sqlite.prepare("SELECT * FROM staff_invitations").all();
  const preview = await accounts.previewInvitation(who("recipient"), {
    token: created.token,
  });
  assert.deepEqual(preview, {
    clinicId: clinic.clinicId,
    clinicName: "Synthetic clinic",
    role: "receptionist",
    status: "pending",
    expiresAt: created.invitation.expiresAt,
  });
  assert.deepEqual(
    sqlite.prepare("SELECT * FROM staff_invitations").all(),
    before,
  );
  assert.equal((await accounts.getAccount(who("recipient"))).clinics.length, 0);
  assert.equal(JSON.stringify(preview).includes(created.token), false);
  await rejectCode(
    () => accounts.previewInvitation(who("other"), { token: created.token }),
    "invitation_unavailable",
  );
  await rejectCode(
    () => accounts.previewInvitation(who("recipient"), { token: "invalid" }),
    "invalid_invitation",
  );
});
test("preview refuses expired, revoked and removed-owner invitations", async (t) => {
  const { accounts, clinic, setTime, sqlite } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  setTime(created.invitation.expiresAt);
  await rejectCode(
    () =>
      accounts.previewInvitation(who("recipient"), { token: created.token }),
    "invitation_unavailable",
  );
  setTime(1800000000000);
  sqlite
    .prepare("UPDATE clinic_memberships SET is_owner=0 WHERE clinic_id=?")
    .run(clinic.clinicId);
  await rejectCode(
    () =>
      accounts.previewInvitation(who("recipient"), { token: created.token }),
    "invitation_unavailable",
  );
  sqlite
    .prepare("UPDATE clinic_memberships SET is_owner=1 WHERE clinic_id=?")
    .run(clinic.clinicId);
  await accounts.revokeInvitation(
    who(),
    clinic.clinicId,
    created.invitation.id,
  );
  await rejectCode(
    () =>
      accounts.previewInvitation(who("recipient"), { token: created.token }),
    "invitation_unavailable",
  );
});
test("accepted preview stays bound to its account and cannot reveal an offboarded membership", async (t) => {
  const { accounts, clinic, users } = await fixture(t);
  const created = await accounts.createInvitation(
    who(),
    clinic.clinicId,
    payload(),
  );
  await accounts.acceptInvitation(who("recipient"), { token: created.token });
  assert.equal(
    (
      await accounts.previewInvitation(who("recipient"), {
        token: created.token,
      })
    ).status,
    "accepted",
  );
  await rejectCode(
    () => accounts.previewInvitation(who("twin"), { token: created.token }),
    "invitation_unavailable",
  );
  await accounts.removeStaff(who(), clinic.clinicId, users.recipient.id);
  await rejectCode(
    () =>
      accounts.previewInvitation(who("recipient"), { token: created.token }),
    "invitation_unavailable",
  );
});

test("preview denies tombstoned issuers and recipients", async (t) => {
  for (const uid of ["owner", "recipient"]) {
    const { accounts, sqlite, clinic } = await fixture(t);
    const created = await accounts.createInvitation(
      who(),
      clinic.clinicId,
      payload(),
    );
    sqlite
      .prepare("INSERT INTO deleted_identities(identity_hash) VALUES (?)")
      .run(await identityHash(uid));
    await rejectCode(
      () =>
        accounts.previewInvitation(who("recipient"), { token: created.token }),
      uid === "owner" ? "invitation_unavailable" : "identity_revoked",
    );
  }
});
