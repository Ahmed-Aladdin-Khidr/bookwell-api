import test from "node:test";
import assert from "node:assert/strict";
import {
  calendlyProvider,
  CalendlyProviderFailure,
} from "../src/features/calendly/provider-client.mjs";
const owner = "https://api.calendly.com/users/AAAAAAAAAAAAAAAA",
  organization = "https://api.calendly.com/organizations/BBBBBBBBBBBBBBBB";
const payload = () => ({
  token_type: "Bearer",
  access_token: "synthetic-access-token",
  refresh_token: "synthetic-refresh-token",
  expires_in: 7200,
  owner,
  organization,
  scope: "users:read",
});
const config = {
  clientId: "synthetic-client",
  clientSecret: "synthetic-client-secret",
  now: () => 1000,
};
test("exchange and single-use refresh use fixed HTTPS form endpoints and never put credentials in URLs", async () => {
  const calls = [],
    provider = calendlyProvider({
      ...config,
      fetcher: async (url, options) => {
        calls.push({ url, options });
        return Response.json(payload());
      },
    });
  const result = await provider.exchangeCode({
    code: "synthetic-authorization-code",
    verifier: "v".repeat(43),
  });
  assert.equal(result.expiresAt, 7201000);
  await provider.refresh(result.refreshToken);
  await provider.revokeToken(result.refreshToken);
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://auth.calendly.com/oauth/token",
      "https://auth.calendly.com/oauth/token",
      "https://auth.calendly.com/oauth/revoke",
    ],
  );
  assert.ok(
    calls.every(
      (c) =>
        c.options.redirect === "error" &&
        c.options.signal instanceof AbortSignal,
    ),
  );
  assert.equal(
    calls[0].options.body.get("redirect_uri"),
    "https://api.booking.aladdinpop.com/v1/integrations/calendly/callback",
  );
  assert.equal(calls[0].options.body.get("code_verifier"), "v".repeat(43));
  assert.equal(calls[1].options.body.get("grant_type"), "refresh_token");
  assert.equal(calls[2].options.body.get("client_secret"), config.clientSecret);
  assert.equal(calls[2].options.body.get("token"), result.refreshToken);
  assert.ok(
    calls
      .slice(0, 2)
      .every(
        (c) =>
          c.options.headers.Authorization ===
          "Basic " + btoa(config.clientId + ":" + config.clientSecret),
      ),
  );
});
test("profile uses only users/me, binds token owner and bounds Arabic name without fetching a returned URL", async () => {
  const calls = [],
    provider = calendlyProvider({
      ...config,
      fetcher: async (url, options) => {
        calls.push({ url, options });
        return Response.json({
          resource: {
            uri: owner,
            name: "ممارس تجريبي",
            email: "clinician@example.invalid",
            avatar_url: "https://evil.invalid",
          },
        });
      },
    });
  assert.deepEqual(
    await provider.currentUser({
      accessToken: "synthetic-access-token",
      ownerUri: owner,
    }),
    {
      ownerUri: owner,
      providerName: "ممارس تجريبي",
      providerEmail: "clinician@example.invalid",
    },
  );
  assert.equal(calls[0].url, "https://api.calendly.com/users/me");
  assert.equal(
    calls[0].options.headers.Authorization,
    "Bearer synthetic-access-token",
  );
  await assert.rejects(() =>
    provider.currentUser({
      accessToken: "synthetic-access-token",
      ownerUri: owner + "other",
    }),
  );
  await assert.rejects(() =>
    provider.currentUser({
      accessToken: "synthetic-access-token",
      ownerUri: "https://evil.invalid/user",
    }),
  );
  assert.equal(calls.length, 2);
});
test("uncertain grants are never retried and raw provider errors/credentials are suppressed", async () => {
  let calls = 0;
  const provider = calendlyProvider({
    ...config,
    fetcher: async () => {
      calls++;
      throw Error("PRIVATE-token-code");
    },
  });
  await assert.rejects(
    () => provider.refresh("synthetic-refresh-token"),
    (e) =>
      e instanceof CalendlyProviderFailure &&
      e.uncertain &&
      e.message === "calendly_provider_unavailable" &&
      !JSON.stringify(e).includes("PRIVATE"),
  );
  assert.equal(calls, 1);
});
test("rate limits, rejected grants and auth failures are categorical with bounded backoff", async () => {
  for (const [status, category] of [
    [429, "calendly_provider_limited"],
    [400, "calendly_provider_rejected"],
    [401, "calendly_reconnect_required"],
    [503, "calendly_provider_unavailable"],
  ]) {
    let calls = 0;
    const provider = calendlyProvider({
      ...config,
      fetcher: async () => {
        calls++;
        return new Response("PRIVATE-provider-message", {
          status,
          headers: { "Retry-After": "99999999999999" },
        });
      },
    });
    await assert.rejects(
      () => provider.refresh("synthetic-refresh-token"),
      (e) =>
        e.category === category &&
        !e.message.includes("PRIVATE") &&
        (status !== 429 || e.retryAfterSeconds === 3600),
    );
    assert.equal(calls, 1);
  }
});
test("oversized, malformed, header-injecting and invalid token/profile responses fail closed", async () => {
  const variants = [
    () => new Response("x".repeat(65537)),
    () =>
      Response.json({ ...payload(), owner: "https://evil.invalid/users/x" }),
    () => Response.json({ ...payload(), expires_in: Number.MAX_SAFE_INTEGER }),
    () =>
      Response.json({
        ...payload(),
        access_token: "secret\r\nInjected: header",
      }),
    () => new Response("not-json"),
  ];
  for (const response of variants) {
    const provider = calendlyProvider({
      ...config,
      fetcher: async () => response(),
    });
    await assert.rejects(
      () => provider.refresh("synthetic-refresh-token"),
      CalendlyProviderFailure,
    );
  }
  let calls = 0;
  const provider = calendlyProvider({
    ...config,
    fetcher: async () => {
      calls++;
      return Response.json(payload());
    },
  });
  await assert.rejects(() => provider.refresh("bad\r\nheader"));
  assert.equal(calls, 0);
});
