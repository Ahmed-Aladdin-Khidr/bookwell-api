// Fixed-host, server-only transport. No logging, redirects, automatic retries or patient endpoints.
const callback =
  "https://api.booking.aladdinpop.com/v1/integrations/calendly/callback";
const tokenPattern = /^[A-Za-z0-9._~+/-]+=*$/;
const userUri = /^https:\/\/api\.calendly\.com\/users\/[A-Za-z0-9-]{8,128}$/;
const organizationUri =
  /^https:\/\/api\.calendly\.com\/organizations\/[A-Za-z0-9-]{8,128}$/;
export class CalendlyProviderFailure extends Error {
  constructor(category, { uncertain = false, retryAfterSeconds = null } = {}) {
    super(category);
    this.name = "CalendlyProviderFailure";
    this.category = category;
    this.uncertain = uncertain;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
const invalid = () => {
  throw new CalendlyProviderFailure("calendly_provider_invalid");
};
function token(value) {
  if (
    typeof value !== "string" ||
    value.length < 16 ||
    value.length > 4096 ||
    !tokenPattern.test(value)
  )
    invalid();
  return value;
}
async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) {
        await reader.cancel();
        invalid();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(all),
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
    return value;
  } catch {
    invalid();
  }
}
export function calendlyProvider({
  clientId,
  clientSecret,
  fetcher = fetch,
  now = Date.now,
}) {
  if (
    typeof clientId !== "string" ||
    !/^[A-Za-z0-9_-]{8,256}$/.test(clientId) ||
    typeof clientSecret !== "string" ||
    !/^[\x21-\x7E]{16,4096}$/.test(clientSecret)
  )
    invalid();
  const basic = "Basic " + btoa(clientId + ":" + clientSecret);
  async function request(url, init) {
    let response;
    try {
      response = await fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new CalendlyProviderFailure("calendly_provider_unavailable", {
        uncertain: init.method === "POST",
      });
    }
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const seconds =
        raw && /^\d+$/.test(raw)
          ? Math.min(3600, Math.max(1, Number(raw)))
          : 60;
      throw new CalendlyProviderFailure("calendly_provider_limited", {
        retryAfterSeconds: seconds,
      });
    }
    if (response.status === 401 || response.status === 403)
      throw new CalendlyProviderFailure("calendly_reconnect_required");
    if (!response.ok)
      throw new CalendlyProviderFailure(
        response.status === 400
          ? "calendly_provider_rejected"
          : "calendly_provider_unavailable",
        { uncertain: init.method === "POST" && response.status >= 500 },
      );
    return response;
  }
  async function grant(parameters) {
    const response = await request("https://auth.calendly.com/oauth/token", {
      method: "POST",
      headers: {
        Authorization: basic,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ client_id: clientId, ...parameters }),
    });
    let value;
    try {
      value = await boundedJson(response);
    } catch {
      throw new CalendlyProviderFailure("calendly_provider_invalid", {
        uncertain: true,
      });
    }
    try {
      if (
        value.token_type !== "Bearer" ||
        !Number.isSafeInteger(value.expires_in) ||
        value.expires_in < 1 ||
        value.expires_in > 86400 ||
        !userUri.test(value.owner) ||
        !organizationUri.test(value.organization)
      )
        invalid();
      const scopes =
        typeof value.scope === "string" && value.scope.length <= 1024
          ? value.scope.trim().split(/\s+/).filter(Boolean)
          : [];
      if (
        scopes.length > 64 ||
        scopes.some((s) => !/^(?:[a-z_]+:(?:read|write)|default)$/.test(s))
      )
        invalid();
      return {
        accessToken: token(value.access_token),
        refreshToken: token(value.refresh_token),
        expiresAt: now() + value.expires_in * 1000,
        ownerUri: value.owner,
        organizationUri: value.organization,
        scopes,
      };
    } catch {
      throw new CalendlyProviderFailure("calendly_provider_invalid", {
        uncertain: true,
      });
    }
  }
  return {
    async exchangeCode({ code, verifier }) {
      if (
        typeof code !== "string" ||
        !/^[A-Za-z0-9_-]{16,1024}$/.test(code) ||
        typeof verifier !== "string" ||
        !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
      )
        invalid();
      return grant({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: callback,
      });
    },
    async refresh(refreshToken) {
      return grant({
        grant_type: "refresh_token",
        refresh_token: token(refreshToken),
      });
    },
    async currentUser({ accessToken, ownerUri }) {
      if (!userUri.test(ownerUri)) invalid();
      const response = await request("https://api.calendly.com/users/me", {
          method: "GET",
          headers: { Authorization: "Bearer " + token(accessToken) },
        }),
        value = (await boundedJson(response)).resource;
      if (
        !value ||
        value.uri !== ownerUri ||
        !userUri.test(value.uri) ||
        typeof value.name !== "string" ||
        !value.name.trim() ||
        value.name.length > 1000 ||
        typeof value.email !== "string" ||
        value.email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)
      )
        invalid();
      return {
        ownerUri: value.uri,
        providerName: Array.from(value.name.trim()).slice(0, 100).join(""),
        providerEmail: value.email,
      };
    },
    async revokeToken(value) {
      await request("https://auth.calendly.com/oauth/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          token: token(value),
        }),
      });
    },
  };
}
