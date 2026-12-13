import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import { d1CalendlyConnections } from "../src/features/calendly/d1-connections.mjs";
import { d1CalendlyCallback } from "../src/features/calendly/d1-oauth-callback.mjs";
import {
  newBrowserBinding,
  hashBrowserBinding,
  openSecretRecord,
} from "../src/features/calendly/oauth-security.mjs";
import { CalendlyProviderFailure } from "../src/features/calendly/provider-client.mjs";
const secret = "ab".repeat(32),
  scope = { clinicId: 7, practitionerId: 1 };
async function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0014_calendly_oauth_attempts.sql",
    "migrations/0015_calendly_oauth_browser.sql",
    "migrations/0016_calendly_connections.sql",
    "migrations/0017_calendly_refresh_leases.sql",
  ]);
  t.after(db.close);
  let time = 1000;
  db.sqlite.exec(
    "INSERT INTO accounts(id,firebase_uid,email) VALUES(1,'one','one@example.invalid'),(2,'two','two@example.invalid');INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone) VALUES(7,1,'synthetic-request','Synthetic clinic','synthetic-clinic','Africa/Cairo'),(8,1,'another-request','Another clinic','another-clinic','Africa/Cairo');INSERT INTO clinic_memberships VALUES(7,1,'practitioner',1),(7,2,'practitioner',0),(8,1,'practitioner',1)",
  );
  const one = { id: 1, verified: true, hash: "a".repeat(64) },
    two = { id: 2, verified: true, hash: "b".repeat(64) },
    calls = { exchange: 0, profile: 0, revoke: [] };
  const tokens = {
    accessToken: "synthetic-access-token",
    refreshToken: "synthetic-refresh-token",
    ownerUri: "https://api.calendly.com/users/AAAAAAAAAAAAAAAA",
    organizationUri: "https://api.calendly.com/organizations/BBBBBBBBBBBBBBBB",
    expiresAt: 7201000,
    scopes: ["users:read"],
  };
  const provider = {
    exchangeCode: async () => {
      calls.exchange++;
      return tokens;
    },
    currentUser: async () => {
      calls.profile++;
      return {
        ownerUri: tokens.ownerUri,
        providerName: "ممارس تجريبي",
        providerEmail: "clinician@example.invalid",
      };
    },
    revokeToken: async (token) => {
      calls.revoke.push(token);
    },
  };
  const assertActive = async (identity) => {
    if (
      !identity.verified ||
      db.sqlite
        .prepare("SELECT 1 FROM deleted_identities WHERE identity_hash=?")
        .get(identity.hash)
    )
      throw Error("revoked");
    return identity.hash;
  };
  const options = {
    readUser: async (identity) => {
      await assertActive(identity);
      return { id: identity.id };
    },
    assertActive,
    clientId: "synthetic-client",
    secretKey: secret,
    provider,
    now: () => time,
  };
  const service = d1CalendlyConnections(db.database, options),
    binding = await hashBrowserBinding(newBrowserBinding()),
    stage = d1CalendlyCallback(db.database, {
      secretKey: secret,
      now: () => time,
    });
  let n = 0;
  const begin = async () => {
    const result = await service.beginCalendlyAuthorization(
      one,
      7,
      { confirmConnect: true, requestId: "synthetic-begin-" + ++n },
      binding,
    );
    return {
      result,
      state: new URL(result.authorizationUrl).searchParams.get("state"),
    };
  };
  const ready = async () => {
    const a = await begin();
    await stage({
      state: a.state,
      code: "synthetic-provider-code",
      bindingHash: binding,
    });
    return a;
  };
  return {
    ...db,
    one,
    two,
    calls,
    provider,
    options,
    service,
    binding,
    begin,
    ready,
    stage,
    tokens,
    advance: (value) => (time = value),
  };
}
test("full private lifecycle encrypts tokens, uses generated commands and never replays a provider exchange", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (await f.service.getCalendlyConnection(f.one, 7)).status,
    "not_connected",
  );
  await f.ready();
  const input = { confirmConnection: true, requestId: "synthetic-complete-1" },
    connected = await f.service.completeCalendlyAuthorization(
      f.one,
      7,
      input,
      f.binding,
    );
  assert.equal(connected.status, "connected");
  assert.equal(connected.version, 1);
  assert.equal(connected.providerName, "ممارس تجريبي");
  assert.equal(f.calls.exchange, 1);
  const stored = f.sqlite.prepare("SELECT * FROM calendly_connections").get();
  assert.equal(JSON.stringify(stored).includes(f.tokens.accessToken), false);
  assert.deepEqual(
    await openSecretRecord(
      secret,
      scope,
      "oauth_tokens",
      JSON.parse(stored.sealed_tokens),
    ),
    f.tokens,
  );
  assert.equal(
    (await f.service.completeCalendlyAuthorization(f.one, 7, input, f.binding))
      .status,
    "connected",
  );
  assert.equal(f.calls.exchange, 1);
  const disconnected = await f.service.disconnectCalendly(f.one, 7, {
    confirmDisconnect: true,
    expectedVersion: 1,
    requestId: "synthetic-disconnect-1",
  });
  assert.equal(disconnected.status, "not_connected");
  assert.equal(disconnected.providerEmail, null);
  assert.equal(disconnected.version, 2);
  assert.equal(disconnected.revocationPending, false);
  assert.deepEqual(f.calls.revoke, [
    f.tokens.refreshToken,
    f.tokens.accessToken,
  ]);
  assert.equal(
    (await f.service.completeCalendlyAuthorization(f.one, 7, input, f.binding))
      .status,
    "not_connected",
  );
  assert.equal(f.calls.exchange, 1);
});
test("fresh confirmation and matching browser/actor/clinic are required after staging", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(
      f.one,
      7,
      { confirmConnection: false, requestId: "synthetic-complete-1" },
      f.binding,
    ),
  );
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(
      f.two,
      7,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      f.binding,
    ),
  );
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(
      f.one,
      8,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      f.binding,
    ),
  );
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(
      f.one,
      7,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      "a".repeat(43),
    ),
  );
  assert.equal(f.calls.exchange, 0);
});
test("concurrent confirmation requests exchange only one code", async (t) => {
  const f = await fixture(t);
  await f.ready();
  let release;
  const barrier = new Promise((resolve) => (release = resolve));
  f.provider.exchangeCode = async () => {
    f.calls.exchange++;
    await barrier;
    return f.tokens;
  };
  const first = f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  for (let wait = 0; !f.calls.exchange && wait < 200; wait++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(f.calls.exchange, 1, "bounded wait for the owned provider stub");
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(
      f.one,
      7,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      f.binding,
    ),
  );
  release();
  await first;
  assert.equal(f.calls.exchange, 1);
});
test("disconnect while provider exchange is in flight wins and queues the orphan grant for revocation", async (t) => {
  const f = await fixture(t);
  await f.ready();
  let release;
  const barrier = new Promise((resolve) => (release = resolve));
  f.provider.exchangeCode = async () => {
    f.calls.exchange++;
    await barrier;
    return f.tokens;
  };
  const connecting = f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  for (let wait = 0; !f.calls.exchange && wait < 200; wait++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(f.calls.exchange, 1, "bounded wait for the owned provider stub");
  await f.service.disconnectCalendly(f.one, 7, {
    confirmDisconnect: true,
    expectedVersion: 0,
    requestId: "synthetic-disconnect-1",
  });
  release();
  await assert.rejects(connecting);
  const current = await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(current.status, "not_connected");
  assert.equal(current.revocationPending, true);
  await f.service.maintainCalendlyConnections();
  assert.equal(
    (await f.service.getCalendlyConnection(f.one, 7)).revocationPending,
    false,
  );
});
test("provider outage after consumption never automatically repeats the code", async (t) => {
  const f = await fixture(t);
  await f.ready();
  f.provider.exchangeCode = async () => {
    f.calls.exchange++;
    throw new CalendlyProviderFailure("calendly_provider_unavailable", {
      uncertain: true,
    });
  };
  const input = { confirmConnection: true, requestId: "synthetic-complete-1" };
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(f.one, 7, input, f.binding),
  );
  await assert.rejects(() =>
    f.service.completeCalendlyAuthorization(f.one, 7, input, f.binding),
  );
  assert.equal(f.calls.exchange, 1);
});
test("disconnect retains a durable cleanup job on provider failure and allows paused-clinic deprovisioning", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  f.provider.revokeToken = async () => {
    throw new CalendlyProviderFailure("calendly_provider_limited", {
      retryAfterSeconds: 60,
    });
  };
  f.sqlite.exec(
    "UPDATE clinics SET platform_paused=1,moderation_version=moderation_version+1 WHERE id=7",
  );
  const result = await f.service.disconnectCalendly(f.one, 7, {
    confirmDisconnect: true,
    expectedVersion: 1,
    requestId: "synthetic-disconnect-1",
  });
  assert.equal(result.status, "not_connected");
  assert.equal(result.revocationPending, true);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get().n,
    1,
  );
});

test("replayed begin is stable and a new attempt invalidates old callback state", async (t) => {
  const f = await fixture(t),
    input = { confirmConnect: true, requestId: "synthetic-stable-begin" };
  const first = await f.service.beginCalendlyAuthorization(
      f.one,
      7,
      input,
      f.binding,
    ),
    again = await f.service.beginCalendlyAuthorization(
      f.one,
      7,
      input,
      f.binding,
    );
  assert.deepEqual(again, first);
  const newer = await f.begin();
  await assert.rejects(() =>
    f.stage({
      state: new URL(first.authorizationUrl).searchParams.get("state"),
      code: "synthetic-provider-code",
      bindingHash: f.binding,
    }),
  );
  assert.equal(
    (await f.service.getCalendlyConnection(f.one, 7)).status,
    "authorizing",
  );
  assert.notEqual(newer.result.authorizationUrl, first.authorizationUrl);
});
test("stale disconnect cannot remove a newer connection and command replay returns current state", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  const input = {
    confirmDisconnect: true,
    expectedVersion: 1,
    requestId: "synthetic-disconnect-1",
  };
  await f.service.disconnectCalendly(f.one, 7, input);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-2" },
    f.binding,
  );
  const current = await f.service.disconnectCalendly(f.one, 7, input);
  assert.equal(current.status, "connected");
  assert.equal(current.version, 3);
  await assert.rejects(() =>
    f.service.disconnectCalendly(f.one, 7, {
      ...input,
      requestId: "synthetic-disconnect-2",
    }),
  );
  assert.equal(
    (await f.service.getCalendlyConnection(f.one, 7)).status,
    "connected",
  );
});
test("role removal and identity revocation atomically queue encrypted provider cleanup", async (t) => {
  for (const change of ["role", "membership", "identity"]) {
    const f = await fixture(t);
    await f.ready();
    await f.service.completeCalendlyAuthorization(
      f.one,
      7,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      f.binding,
    );
    if (change === "role")
      f.sqlite.exec(
        "UPDATE clinic_memberships SET role='receptionist' WHERE clinic_id=7 AND account_id=1",
      );
    if (change === "membership")
      f.sqlite.exec(
        "DELETE FROM clinic_memberships WHERE clinic_id=7 AND account_id=1",
      );
    if (change === "identity")
      f.sqlite
        .prepare("INSERT INTO deleted_identities VALUES(?)")
        .run(f.one.hash);
    const row = f.sqlite
      .prepare(
        "SELECT status,sealed_tokens,provider_email FROM calendly_connections WHERE clinic_id=7 AND practitioner_id=1",
      )
      .get();
    assert.equal(row.status, "not_connected");
    assert.equal(row.sealed_tokens, null);
    assert.equal(row.provider_email, null);
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get()
        .n,
      1,
    );
    await assert.rejects(() => f.service.getCalendlyConnection(f.one, 7));
    await f.service.maintainCalendlyConnections();
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get()
        .n,
      0,
    );
  }
});
test("clinic deletion preserves the encrypted cleanup outbox after cascading connection removal", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  f.sqlite.exec(
    "DELETE FROM clinic_memberships WHERE clinic_id=7;DELETE FROM clinics WHERE id=7",
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_connections").get().n,
    0,
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get().n,
    1,
  );
  await f.service.maintainCalendlyConnections();
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get().n,
    0,
  );
});

test("staged authorization cannot be silently reopened by replaying begin", async (t) => {
  const f = await fixture(t),
    input = { confirmConnect: true, requestId: "synthetic-begin-stable" };
  const begun = await f.service.beginCalendlyAuthorization(
    f.one,
    7,
    input,
    f.binding,
  );
  await f.stage({
    state: new URL(begun.authorizationUrl).searchParams.get("state"),
    code: "synthetic-provider-code",
    bindingHash: f.binding,
  });
  await assert.rejects(
    () => f.service.beginCalendlyAuthorization(f.one, 7, input, f.binding),
    (e) => e.code === "calendly_authorization_staged",
  );
  assert.equal(f.calls.exchange, 0);
});
test("bounded maintenance clears expired authentication secrets without touching clinical records", async (t) => {
  const f = await fixture(t);
  await f.ready();
  f.advance(5000000);
  await f.service.maintainCalendlyConnections();
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_oauth_attempts").get()
      .n,
    0,
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM accounts").get().n,
    2,
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM clinics").get().n,
    2,
  );
});

test("expired access refreshes once, rotates both tokens and retains the connection version", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  let refreshes = 0;
  f.provider.refresh = async (token) => {
    refreshes++;
    assert.equal(token, f.tokens.refreshToken);
    return {
      ...f.tokens,
      accessToken: "rotated-access-token",
      refreshToken: "rotated-refresh-token",
      expiresAt: 15000000,
    };
  };
  f.advance(7200000);
  const current = await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(current.status, "connected");
  assert.equal(current.version, 1);
  assert.equal(refreshes, 1);
  const saved = await openSecretRecord(
    secret,
    scope,
    "oauth_tokens",
    JSON.parse(
      f.sqlite.prepare("SELECT sealed_tokens FROM calendly_connections").get()
        .sealed_tokens,
    ),
  );
  assert.equal(saved.refreshToken, "rotated-refresh-token");
  assert.equal(
    f.sqlite.prepare("SELECT refresh_nonce FROM calendly_connections").get()
      .refresh_nonce,
    null,
  );
  await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(refreshes, 1);
});
test("uncertain refresh is not retried and requires reconnection with durable old-grant cleanup", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  let refreshes = 0;
  f.provider.refresh = async () => {
    refreshes++;
    throw new CalendlyProviderFailure("calendly_provider_unavailable", {
      uncertain: true,
    });
  };
  f.advance(7200000);
  const current = await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(current.status, "reconnect_required");
  assert.equal(current.revocationPending, true);
  assert.equal(refreshes, 1);
  await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(refreshes, 1);
});
test("concurrent refresh callers cannot reuse one single-use token", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  f.advance(7200000);
  let release,
    refreshes = 0;
  const barrier = new Promise((resolve) => (release = resolve));
  f.provider.refresh = async () => {
    refreshes++;
    await barrier;
    return {
      ...f.tokens,
      refreshToken: "rotated-refresh-token",
      accessToken: "rotated-access-token",
      expiresAt: 15000000,
    };
  };
  const first = f.service.getCalendlyConnection(f.one, 7);
  for (let wait = 0; !refreshes && wait < 200; wait++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(refreshes, 1);
  await assert.rejects(
    () => f.service.getCalendlyConnection(f.one, 7),
    (e) => e.code === "calendly_processing",
  );
  release();
  await first;
  assert.equal(refreshes, 1);
});
test("an expired refresh lease does not reuse its unknown single-use token", async (t) => {
  const f = await fixture(t);
  await f.ready();
  await f.service.completeCalendlyAuthorization(
    f.one,
    7,
    { confirmConnection: true, requestId: "synthetic-complete-1" },
    f.binding,
  );
  let refreshes = 0;
  f.provider.refresh = async () => {
    refreshes++;
    return f.tokens;
  };
  f.advance(7200000);
  f.sqlite
    .prepare(
      "UPDATE calendly_connections SET refresh_nonce=?,refresh_started_at=?,refresh_lease_until=?",
    )
    .run(crypto.randomUUID(), 7100000, 7145000);
  const current = await f.service.getCalendlyConnection(f.one, 7);
  assert.equal(current.status, "reconnect_required");
  assert.equal(current.revocationPending, true);
  assert.equal(refreshes, 0);
});
test("cleanup never revokes a grant that is still the active authorized connection after uncertain SQL delivery", async (t) => {
  const f = await fixture(t);
  await f.ready();
  let injected = false;
  const database = {
    ...f.database,
    prepare: (sql) => {
      const prepared = f.database.prepare(sql);
      if (!sql.startsWith("INSERT INTO calendly_connections")) return prepared;
      return {
        bind: (...values) => {
          const bound = prepared.bind(...values);
          return {
            ...bound,
            run: async () => {
              const result = await bound.run();
              if (!injected) {
                injected = true;
                throw Error("synthetic transport interruption after commit");
              }
              return result;
            },
          };
        },
      };
    },
  };
  const service = d1CalendlyConnections(database, f.options);
  await assert.rejects(() =>
    service.completeCalendlyAuthorization(
      f.one,
      7,
      { confirmConnection: true, requestId: "synthetic-complete-1" },
      f.binding,
    ),
  );
  assert.equal(
    (await service.getCalendlyConnection(f.one, 7)).status,
    "connected",
  );
  await service.maintainCalendlyConnections();
  assert.deepEqual(f.calls.revoke, []);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_revocations").get().n,
    0,
  );
});

test("concurrent identical begin commands restore one exact authorization instead of duplicating attempts", async (t) => {
  const f = await fixture(t),
    input = { confirmConnect: true, requestId: "synthetic-concurrent-begin" };
  const results = await Promise.all([
    f.service.beginCalendlyAuthorization(f.one, 7, input, f.binding),
    f.service.beginCalendlyAuthorization(f.one, 7, input, f.binding),
  ]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_oauth_attempts").get()
      .n,
    1,
  );
});
