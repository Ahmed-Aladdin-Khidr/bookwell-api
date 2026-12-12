import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { publicDirectory } from "../src/features/directory/d1-directory.mjs";
import { createApp } from "../src/app.mjs";
const who = (uid = "owner") => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
  name: "Private " + uid,
});
const profile = {
  name: "Public synthetic clinic",
  nameAr: "عيادة تجريبية",
  specialty: "General medicine",
  specialtyAr: "طب عام",
  location: "Synthetic city",
  locationAr: "مدينة تجريبية",
  description: "Owner-approved public text",
  descriptionAr: "نص عام",
  publicPhone: "",
  publicEmail: "",
};
async function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0005_public_directory.sql",
  ]);
  t.after(db.close);
  const accounts = d1Accounts(db.database);
  const users = {};
  for (const uid of ["owner", "other", "staff", "patient"])
    users[uid] = (await accounts.createSession(who(uid))).user;
  const clinic = await accounts.createClinic(who(), {
    name: "Internal workspace name",
    timezone: "UTC",
    requestId: "synthetic-clinic-0001",
  });
  for (const uid of ["staff", "patient"])
    db.sqlite
      .prepare(
        "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES (?,?,?,0)",
      )
      .run(
        clinic.clinicId,
        users[uid].id,
        uid === "staff" ? "receptionist" : "patient",
      );
  return {
    ...db,
    accounts,
    users,
    clinic,
    directory: publicDirectory(db.database),
  };
}
const rejected = (action, code) =>
  assert.rejects(action, (e) => e.code === code);
const publish = (accounts, clinic, details = profile) =>
  accounts.updateClinicDirectorySettings(who(), clinic.clinicId, {
    published: true,
    confirmPublic: true,
    profile: details,
  });
test("new clinics are private and expose neither a profile nor inherited account details", async (t) => {
  const { accounts, clinic, directory } = await fixture(t);
  assert.deepEqual(
    await accounts.getClinicDirectorySettings(who(), clinic.clinicId),
    { published: false },
  );
  assert.deepEqual(await directory.list(), { clinics: [], nextAfter: null });
  await rejected(() => directory.get(clinic.slug), "clinic_not_found");
});
test("only a current clinic owner can inspect or publish settings", async (t) => {
  const { accounts, clinic } = await fixture(t);
  await accounts.createClinic(who("other"), {
    name: "Other workspace",
    timezone: "UTC",
    requestId: "synthetic-clinic-0002",
  });
  for (const uid of ["other", "staff", "patient"]) {
    await rejected(
      () => accounts.getClinicDirectorySettings(who(uid), clinic.clinicId),
      "owner_required",
    );
    await rejected(
      () =>
        accounts.updateClinicDirectorySettings(who(uid), clinic.clinicId, {
          published: true,
          confirmPublic: true,
          profile,
        }),
      "owner_required",
    );
  }
});
test("publishing needs complete deliberate public details and explicit consent before any storage", async (t) => {
  const { accounts, clinic, sqlite } = await fixture(t);
  for (const body of [
    { published: true },
    { published: true, profile },
    { published: true, confirmPublic: true },
    { published: true, confirmPublic: false, profile },
    {
      published: true,
      confirmPublic: true,
      profile: { ...profile, name: "  " },
    },
    {
      published: true,
      confirmPublic: true,
      profile: { ...profile, staffEmail: "private@example.invalid" },
    },
  ])
    await rejected(
      () =>
        accounts.updateClinicDirectorySettings(who(), clinic.clinicId, body),
      "invalid_publication",
    );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM clinic_directory_profiles").get().n,
    0,
  );
});
test("public summaries and profiles contain only explicit owner-approved fields", async (t) => {
  const { accounts, clinic, directory } = await fixture(t);
  await publish(accounts, clinic, {
    ...profile,
    publicEmail: "frontdesk@example.invalid",
  });
  const page = await directory.list();
  assert.equal(page.clinics[0].nameAr, profile.nameAr);
  assert.deepEqual(
    Object.keys(page.clinics[0]).sort(),
    [
      "clinicId",
      "slug",
      "name",
      "nameAr",
      "specialty",
      "specialtyAr",
      "location",
      "locationAr",
    ].sort(),
  );
  const full = await directory.get(clinic.slug);
  assert.equal(full.profile.publicEmail, "frontdesk@example.invalid");
  const output = JSON.stringify([page, full]);
  for (const secret of [
    "Internal workspace name",
    "owner@example.invalid",
    "staff@example.invalid",
    "patient@example.invalid",
    "memberships",
    "firebase_uid",
  ])
    assert.equal(output.includes(secret), false);
});
test("withdrawal removes public discovery immediately and retains only the private owner draft", async (t) => {
  const { accounts, clinic, directory } = await fixture(t);
  await publish(accounts, clinic);
  const result = await accounts.updateClinicDirectorySettings(
    who(),
    clinic.clinicId,
    { published: false },
  );
  assert.equal(result.published, false);
  assert.deepEqual(result.profile, profile);
  assert.equal((await directory.list()).clinics.length, 0);
  await rejected(() => directory.get(clinic.slug), "clinic_not_found");
  assert.deepEqual(
    (await accounts.getClinicDirectorySettings(who(), clinic.clinicId)).profile,
    profile,
  );
});
test("unpublished drafts remain private and publication rolls back its profile on transaction failure", async (t) => {
  const { accounts, clinic, sqlite, directory } = await fixture(t);
  await accounts.updateClinicDirectorySettings(who(), clinic.clinicId, {
    published: false,
    profile,
  });
  assert.equal((await directory.list()).clinics.length, 0);
  sqlite.exec(
    "CREATE TRIGGER reject_publication BEFORE UPDATE ON clinics WHEN NEW.directory_visible=1 BEGIN SELECT RAISE(ABORT,'synthetic failure'); END;",
  );
  await assert.rejects(() =>
    publish(accounts, clinic, { ...profile, name: "Should roll back" }),
  );
  assert.equal(
    (await accounts.getClinicDirectorySettings(who(), clinic.clinicId)).profile
      .name,
    profile.name,
  );
  assert.equal((await directory.list()).clinics.length, 0);
});
test("bounded pagination and bilingual filters never interpret wildcard or SQL syntax", async (t) => {
  const { accounts, clinic, directory } = await fixture(t);
  await publish(accounts, clinic);
  const second = await accounts.createClinic(who(), {
    name: "Second internal workspace",
    timezone: "UTC",
    requestId: "synthetic-clinic-0002",
  });
  await publish(accounts, second, {
    ...profile,
    name: "Second public clinic",
    specialty: "Skin care",
    specialtyAr: "جلدية",
  });
  const first = await directory.list({ limit: "1" });
  assert.equal(first.clinics.length, 1);
  assert.equal(first.nextAfter, clinic.clinicId);
  const next = await directory.list({ limit: 1, after: first.nextAfter });
  assert.equal(next.clinics[0].clinicId, second.clinicId);
  assert.equal(next.nextAfter, null);
  assert.equal(
    (await directory.list({ specialty: "طب عام" })).clinics.length,
    1,
  );
  assert.equal(
    (await directory.list({ location: "SYNTHETIC CITY" })).clinics.length,
    2,
  );
  for (const specialty of ["%", "' OR 1=1 --"])
    assert.equal((await directory.list({ specialty })).clinics.length, 0);
  for (const opts of [
    { limit: 51 },
    { limit: -1 },
    { after: "bad" },
    { after: 9007199254740992 },
    { specialty: "x".repeat(81) },
    { location: "x".repeat(161) },
  ])
    await assert.rejects(
      () => directory.list(opts),
      (e) => e.status === 400,
    );
});
test("tombstoned owners cannot change publication settings", async (t) => {
  const { accounts, clinic, sqlite, directory } = await fixture(t);
  sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash) VALUES (?)")
    .run(await identityHash("owner"));
  await rejected(() => publish(accounts, clinic), "identity_revoked");
  await rejected(
    () => accounts.getClinicDirectorySettings(who(), clinic.clinicId),
    "identity_revoked",
  );
  assert.equal((await directory.list()).clinics.length, 0);
});
test("owner loss between authorization and transaction cannot publish or store a draft", async (t) => {
  const { accounts, clinic, sqlite, database, directory, users } =
    await fixture(t);
  const original = database.batch;
  database.batch = async (writes) => {
    sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(clinic.clinicId, users.owner.id);
    return original(writes);
  };
  await rejected(() => publish(accounts, clinic), "owner_required");
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM clinic_directory_profiles").get().n,
    0,
  );
  assert.equal((await directory.list()).clinics.length, 0);
});
test("corrupt or private-field-contaminated stored profiles fail closed instead of leaking fields", async (t) => {
  const { accounts, clinic, sqlite, directory } = await fixture(t);
  await publish(accounts, clinic);
  sqlite
    .prepare(
      "UPDATE clinic_directory_profiles SET profile_json=? WHERE clinic_id=?",
    )
    .run(
      JSON.stringify({ ...profile, memberships: ["private"] }),
      clinic.clinicId,
    );
  await rejected(() => directory.get(clinic.slug), "temporarily_unavailable");
  const page = await directory.list();
  assert.equal(JSON.stringify(page).includes("memberships"), false);
});
test("public routes work anonymously while owner routes retain authentication, CORS and query-token guards", async (t) => {
  const { accounts, clinic, directory } = await fixture(t);
  await publish(accounts, clinic);
  const app = createApp({
    accounts,
    directory,
    verifyIdentity: async (uid) => who(uid),
  });
  const send = (path, method = "GET", body, uid) =>
    app(
      new Request("https://api.example.invalid/v1" + path, {
        method,
        headers: {
          origin: "https://booking.aladdinpop.com",
          ...(uid ? { authorization: "Bearer " + uid } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const list = await send("/directory");
  assert.equal(list.status, 200);
  assert.equal(list.headers.get("cache-control"), "no-store");
  assert.equal(list.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal((await send("/directory/" + clinic.slug)).status, 200);
  assert.equal(
    (await send("/clinics/" + clinic.clinicId + "/directory")).status,
    401,
  );
  assert.equal(
    (
      await send(
        "/clinics/" + clinic.clinicId + "/directory",
        "PATCH",
        { published: false },
        "staff",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await send(
        "/clinics/" + clinic.clinicId + "/directory?token=synthetic",
        "PATCH",
        { published: false },
        "owner",
      )
    ).status,
    400,
  );
  assert.equal((await send("/directory", "POST")).status, 405);
  assert.equal((await send("/directory/not-a-slug")).status, 404);
  const preflight = await app(
    new Request(
      "https://api.example.invalid/v1/clinics/" +
        clinic.clinicId +
        "/directory",
      {
        method: "OPTIONS",
        headers: {
          origin: "https://booking.aladdinpop.com",
          "access-control-request-method": "PATCH",
          "access-control-request-headers": "Authorization, Content-Type",
        },
      },
    ),
  );
  assert.equal(preflight.status, 204);
  const closed = createApp({ directory });
  assert.equal(
    (await closed(new Request("https://api.example.invalid/v1/directory")))
      .status,
    200,
  );
});
