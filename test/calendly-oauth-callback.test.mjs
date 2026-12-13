import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  createAuthorizationAttempt,
  newBrowserBinding,
  hashBrowserBinding,
  openSecretRecord,
} from "../src/features/calendly/oauth-security.mjs";
import { d1CalendlyCallback } from "../src/features/calendly/d1-oauth-callback.mjs";
const secret = "ab".repeat(32),
  scope = { clinicId: 7, practitionerId: 1 };
async function fixture(t) {
  const f = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0014_calendly_oauth_attempts.sql",
    "migrations/0015_calendly_oauth_browser.sql",
  ]);
  t.after(f.close);
  f.sqlite.exec(
    "INSERT INTO accounts(id,firebase_uid,email) VALUES(1,'synthetic','synthetic@example.invalid');INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone) VALUES(7,1,'synthetic-request','Synthetic clinic','synthetic-clinic','Africa/Cairo');INSERT INTO clinic_memberships VALUES(7,1,'practitioner',1)",
  );
  const a = await createAuthorizationAttempt({
      clientId: "synthetic-client",
      secretKey: secret,
      scope,
      now: 1000,
    }),
    state = new URL(a.authorizationUrl).searchParams.get("state"),
    bindingHash = await hashBrowserBinding(newBrowserBinding());
  f.sqlite
    .prepare(
      "INSERT INTO calendly_oauth_attempts(state_hash,clinic_id,practitioner_id,identity_hash,sealed_verifier,created_at,expires_at,browser_binding_hash) VALUES(?,?,?,?,?,?,?,?)",
    )
    .run(
      a.stateHash,
      7,
      1,
      "a".repeat(64),
      JSON.stringify(a.sealedVerifier),
      1000,
      a.expiresAt,
      bindingHash,
    );
  return {
    ...f,
    state,
    bindingHash,
    stage: d1CalendlyCallback(f.database, {
      secretKey: secret,
      now: () => 2000,
    }),
  };
}
test("callback stages only an encrypted code once; it does not consume the Firebase completion attempt", async (t) => {
  const f = await fixture(t),
    code = "synthetic-provider-authorization";
  assert.deepEqual(
    await f.stage({ state: f.state, code, bindingHash: f.bindingHash }),
    { staged: true },
  );
  const row = f.sqlite.prepare("SELECT * FROM calendly_oauth_attempts").get();
  assert.equal(row.consumed_at, null);
  assert.equal(row.callback_at, 2000);
  assert.equal(JSON.stringify(row).includes(code), false);
  assert.equal(JSON.stringify(row).includes(f.state), false);
  assert.deepEqual(
    await openSecretRecord(
      secret,
      scope,
      "oauth_attempt",
      JSON.parse(row.sealed_code),
    ),
    { code, state: f.state },
  );
  await assert.rejects(() =>
    f.stage({ state: f.state, code, bindingHash: f.bindingHash }),
  );
});
test("state without matching browser binding grants nothing and cannot burn a valid attempt", async (t) => {
  const f = await fixture(t),
    wrongBinding = await hashBrowserBinding(newBrowserBinding());
  await assert.rejects(() =>
    f.stage({
      state: f.state,
      code: "synthetic-provider-code",
      bindingHash: wrongBinding,
    }),
  );
  assert.equal(
    f.sqlite.prepare("SELECT callback_at FROM calendly_oauth_attempts").get()
      .callback_at,
    null,
  );
  assert.equal(
    (
      await f.stage({
        state: f.state,
        code: "synthetic-provider-code",
        bindingHash: f.bindingHash,
      })
    ).staged,
    true,
  );
});
test("concurrent callbacks stage at most one provider code", async (t) => {
  const f = await fixture(t),
    results = await Promise.allSettled(
      ["synthetic-provider-code-1", "synthetic-provider-code-2"].map((code) =>
        f.stage({ state: f.state, code, bindingHash: f.bindingHash }),
      ),
    );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
test("explicit denial invalidates only its matching attempt and stores no code", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(
    await f.stage({ state: f.state, denied: true, bindingHash: f.bindingHash }),
    { staged: false },
  );
  const row = f.sqlite
    .prepare("SELECT consumed_at,sealed_code FROM calendly_oauth_attempts")
    .get();
  assert.equal(row.consumed_at, 2000);
  assert.equal(row.sealed_code, null);
});
test("role changes and identity revocation immediately before UPDATE prevent staging", async (t) => {
  for (const change of ["role", "deleted"]) {
    const f = await fixture(t);
    let changed = false;
    const db = {
      prepare: (sql) => {
        if (!changed && sql.startsWith("UPDATE calendly_oauth_attempts")) {
          changed = true;
          if (change === "role")
            f.sqlite.exec(
              "UPDATE clinic_memberships SET role='receptionist' WHERE clinic_id=7 AND account_id=1",
            );
          else
            f.sqlite
              .prepare("INSERT INTO deleted_identities VALUES(?)")
              .run("a".repeat(64));
        }
        return f.database.prepare(sql);
      },
    };
    await assert.rejects(() =>
      d1CalendlyCallback(db, { secretKey: secret, now: () => 2000 })({
        state: f.state,
        code: "synthetic-provider-code",
        bindingHash: f.bindingHash,
      }),
    );
    assert.equal(
      f.sqlite.prepare("SELECT callback_at FROM calendly_oauth_attempts").get()
        .callback_at,
      null,
    );
  }
});
