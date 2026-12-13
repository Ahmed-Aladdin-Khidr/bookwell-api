import test from "node:test";
import assert from "node:assert/strict";
import {
  readBrowserBinding,
  assertIntegrationOrigin,
} from "../src/features/calendly/browser-binding.mjs";
import {
  hashOAuthState,
  hashBrowserBinding,
} from "../src/features/calendly/oauth-security.mjs";
const request = (cookie) =>
  new Request(
    "https://api.booking.aladdinpop.com/v1/clinics/7/integrations/calendly/authorize",
    { headers: cookie ? { cookie } : undefined },
  );
test("host-only browser binding is opaque, purpose-hashed, secure and never a Firebase credential", async () => {
  const first = await readBrowserBinding(request(), { create: true });
  assert.match(
    first.setCookie,
    /; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/,
  );
  assert.ok(!first.setCookie.includes("Domain="));
  const cookie = first.setCookie.split(";")[0],
    value = cookie.split("=")[1];
  assert.equal(value.length, 43);
  assert.equal(first.hash, await hashBrowserBinding(value));
  assert.notEqual(first.hash, await hashOAuthState(value));
  const next = await readBrowserBinding(request(cookie));
  assert.equal(next.hash, first.hash);
  assert.equal(next.setCookie, null);
});
test("missing, duplicated, oversized and malformed cookies fail closed", async () => {
  for (const cookie of [
    null,
    "__Host-bookwell_calendly=short",
    "x".repeat(8193),
    "__Host-bookwell_calendly=" +
      "a".repeat(43) +
      "; __Host-bookwell_calendly=" +
      "b".repeat(43),
  ])
    await assert.rejects(() => readBrowserBinding(request(cookie)));
});
test("only exact branded app origin may initiate credentialed integration operations", () => {
  for (const origin of [
    null,
    "null",
    "https://booking.aladdinpop.com",
    "https://app.booking.aladdinpop.com.evil.invalid",
    "http://app.booking.aladdinpop.com",
    "https://app.booking.aladdinpop.com:443",
  ])
    assert.throws(() =>
      assertIntegrationOrigin(
        new Request("https://api.booking.aladdinpop.com", {
          headers: origin ? { origin } : undefined,
        }),
      ),
    );
  assert.doesNotThrow(() =>
    assertIntegrationOrigin(
      new Request("https://api.booking.aladdinpop.com", {
        headers: { origin: "https://app.booking.aladdinpop.com" },
      }),
    ),
  );
});
