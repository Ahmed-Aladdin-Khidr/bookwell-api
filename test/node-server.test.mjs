import test from "node:test";
import assert from "node:assert/strict";
import { createNodeServer } from "../src/node-server.mjs";
import { createApp } from "../src/app.mjs";
import { d1Accounts } from "../src/features/accounts/d1-accounts.mjs";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
test("Node HTTP adapter forwards actual authenticated JSON profile mutations", async (t) => {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
  ]);
  t.after(db.close);
  const handle = createApp({
    accounts: d1Accounts(db.database),
    verifyIdentity: async () => ({
      uid: "synthetic",
      email: "synthetic@example.invalid",
      emailVerified: true,
    }),
  });
  const server = createNodeServer(handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/v1";
  const headers = {
    authorization: "Bearer synthetic-test-token",
    "content-type": "application/json",
  };
  assert.equal(
    (await fetch(base + "/session", { method: "POST", headers })).status,
    200,
  );
  const response = await fetch(base + "/me", {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      name: "مستخدم",
      phone: "+20 100 000 0000",
      language: "ar",
    }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).name, "مستخدم");
  assert.equal((await fetch(base + "/me")).status, 401);
  assert.equal(
    (
      await fetch(base + "/me", {
        method: "PATCH",
        headers,
        body: "x".repeat(9000),
      })
    ).status,
    413,
  );
});
