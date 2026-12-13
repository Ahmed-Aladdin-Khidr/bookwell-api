import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import { d1Accounts } from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
const origin = "https://app.booking.aladdinpop.com",
  base = "https://api.booking.aladdinpop.com/v1";
const actor = { uid: "one", email: "one@example.invalid", emailVerified: true };
function fixture(t) {
  const db = sqliteD1(
    fs
      .readdirSync(new URL("../migrations", import.meta.url))
      .filter((n) => n.endsWith(".sql"))
      .sort()
      .map((n) => "migrations/" + n),
  );
  t.after(db.close);
  let exchanges = 0,
    verifications = 0;
  db.sqlite.exec(
    "INSERT INTO accounts(id,firebase_uid,email) VALUES(1,'one','one@example.invalid');INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone) VALUES(7,1,'synthetic-request','Synthetic clinic','synthetic-clinic','Africa/Cairo');INSERT INTO clinic_memberships VALUES(7,1,'practitioner',1)",
  );
  const provider = {
    exchangeCode: async () => {
      exchanges++;
      return {
        accessToken: "synthetic-access-token",
        refreshToken: "synthetic-refresh-token",
        ownerUri: "https://api.calendly.com/users/AAAAAAAAAAAAAAAA",
        organizationUri:
          "https://api.calendly.com/organizations/BBBBBBBBBBBBBBBB",
        expiresAt: 7201000,
        scopes: ["users:read"],
      };
    },
    currentUser: async () => ({
      providerName: "ممارس تجريبي",
      providerEmail: "clinician@example.invalid",
    }),
    revokeToken: async () => {},
  };
  const accounts = d1Accounts(db.database, {
    now: () => 1000,
    calendly: {
      clientId: "synthetic-client",
      secretKey: "ab".repeat(32),
      provider,
    },
  });
  const app = createApp({
    accounts,
    verifyIdentity: async (token) => {
      verifications++;
      if (token !== "synthetic-token") throw Error("invalid");
      return actor;
    },
    accountLimiter: async () => true,
  });
  const request = (
    path,
    {
      method = "GET",
      body,
      cookie,
      site = origin,
      bearer = true,
      ...extra
    } = {},
  ) =>
    new Request(base + path, {
      method,
      headers: {
        ...(site ? { origin: site } : {}),
        ...(bearer ? { authorization: "Bearer synthetic-token" } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  return {
    ...db,
    app,
    accounts,
    request,
    counts: () => ({ exchanges, verifications }),
  };
}
test("HTTP flow stages without bearer exchange then requires fresh bearer, binding and explicit confirmation", async (t) => {
  const f = fixture(t),
    path = "/clinics/7/integrations/calendly";
  const started = await f.app(
    f.request(path + "/authorize", {
      method: "POST",
      body: { confirmConnect: true, requestId: "synthetic-begin-1" },
    }),
  );
  assert.equal(started.status, 200);
  assert.equal(started.headers.get("access-control-allow-credentials"), "true");
  const cookie = started.headers.get("set-cookie").split(";")[0];
  assert.ok(cookie.startsWith("__Host-bookwell_calendly="));
  assert.match(
    started.headers.get("set-cookie"),
    /HttpOnly; Secure; SameSite=Lax/,
  );
  const start = await started.json(),
    state = new URL(start.authorizationUrl).searchParams.get("state"),
    before = f.counts().verifications;
  const callback = await f.app(
    f.request(
      "/integrations/calendly/callback?state=" +
        state +
        "&code=synthetic-provider-code",
      { cookie, bearer: false, site: null },
    ),
  );
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("location"), origin + "/app/");
  assert.equal(callback.headers.get("cache-control"), "no-store");
  assert.equal(callback.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(f.counts(), { exchanges: 0, verifications: before });
  assert.equal(
    (await (await f.app(f.request(path))).json()).status,
    "pending_confirmation",
  );
  const unauth = await f.app(
    f.request(path + "/complete", {
      method: "POST",
      body: { confirmConnection: true, requestId: "synthetic-complete-1" },
      cookie,
      bearer: false,
    }),
  );
  assert.equal(unauth.status, 401);
  assert.equal(f.counts().exchanges, 0);
  const complete = await f.app(
    f.request(path + "/complete", {
      method: "POST",
      body: { confirmConnection: true, requestId: "synthetic-complete-1" },
      cookie,
    }),
  );
  assert.equal(complete.status, 200);
  assert.equal((await complete.json()).status, "connected");
  assert.equal(f.counts().exchanges, 1);
  const disconnected = await f.app(
    f.request(path, {
      method: "DELETE",
      body: {
        confirmDisconnect: true,
        expectedVersion: 1,
        requestId: "synthetic-disconnect-1",
      },
    }),
  );
  assert.equal(disconnected.status, 200);
  assert.equal((await disconnected.json()).status, "not_connected");
  assert.equal(
    disconnected.headers.get("access-control-allow-credentials"),
    null,
  );
});
test("credentialed CORS is restricted to the branded app and integration mutations only", async (t) => {
  const f = fixture(t),
    path = "/clinics/7/integrations/calendly/authorize";
  for (const site of [
    "https://booking.aladdinpop.com",
    "https://bookwell-web.pages.dev",
    "https://app.booking.aladdinpop.com.evil.invalid",
  ]) {
    const response = await f.app(
      f.request(path, {
        method: "OPTIONS",
        site,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      }),
    );
    assert.equal(response.status, 403);
    assert.equal(
      response.headers.get("access-control-allow-credentials"),
      null,
    );
  }
  const allowed = await f.app(
    f.request(path, {
      method: "OPTIONS",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type",
    }),
  );
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
  const account = await f.app(f.request("/me"));
  assert.equal(account.headers.get("access-control-allow-credentials"), null);
  const noOrigin = await f.app(
    f.request(path, {
      method: "POST",
      site: null,
      body: { confirmConnect: true, requestId: "synthetic-begin-1" },
    }),
  );
  assert.equal(noOrigin.status, 403);
});
test("callback refuses state-only, duplicate query keys, arbitrary errors and unknown body channels", async (t) => {
  const f = fixture(t);
  for (const path of [
    "/integrations/calendly/callback?state=x&state=y&code=synthetic-provider-code",
    "/integrations/calendly/callback?state=x&code=synthetic-provider-code",
    "/integrations/calendly/callback?state=x&code=synthetic-provider-code&redirect=https://evil.invalid",
  ]) {
    const response = await f.app(
      f.request(path, { bearer: false, site: null }),
    );
    assert.ok([400, 409].includes(response.status));
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  }
  const response = await f.app(
    f.request("/integrations/calendly/callback", {
      method: "POST",
      body: { state: "x" },
      site: null,
      bearer: false,
    }),
  );
  assert.equal(response.status, 405);
  assert.equal(f.counts().exchanges, 0);
});
test("production default exposes no callback or connection capability even with synthetic cookies", async () => {
  const app = createApp();
  const callback = await app(
    new Request(base + "/integrations/calendly/callback?state=x&code=y"),
  );
  assert.equal(callback.status, 503);
  assert.equal(callback.headers.get("cache-control"), "no-store");
  const privateRead = await app(
    new Request(base + "/clinics/7/integrations/calendly", {
      headers: { authorization: "Bearer synthetic" },
    }),
  );
  assert.equal(privateRead.status, 503);
});

test("a rejected browser navigation returns to the branded app without exposing codes or claiming a connection", async (t) => {
  const f = fixture(t);
  const response = await f.app(
    f.request(
      "/integrations/calendly/callback?state=invalid&code=synthetic-provider-code",
      { bearer: false, site: null, "sec-fetch-mode": "navigate" },
    ),
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), origin + "/app/");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(f.counts().exchanges, 0);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM calendly_connections").get().n,
    0,
  );
});
