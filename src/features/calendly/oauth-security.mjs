// Server-only primitives. Callers must authorize current practitioner membership.
// No provider requests, routes or production configuration are enabled here.
const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { fatal: true });
const callback =
  "https://api.booking.aladdinpop.com/v1/integrations/calendly/callback";
const fail = () => {
  throw Error("calendly_security_validation_failed");
};
const b64 = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
function decode(value) {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > 24000 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    fail();
  try {
    const bytes = Uint8Array.from(
      atob(value.replaceAll("-", "+").replaceAll("_", "/")),
      (c) => c.charCodeAt(0),
    );
    if (b64(bytes) !== value) fail();
    return bytes;
  } catch {
    fail();
  }
}
function context(value, purpose) {
  if (
    !value ||
    !Number.isSafeInteger(value.clinicId) ||
    value.clinicId < 1 ||
    !Number.isSafeInteger(value.practitionerId) ||
    value.practitionerId < 1 ||
    !["oauth_attempt", "oauth_tokens"].includes(purpose)
  )
    fail();
  return encoder.encode(
    JSON.stringify([
      "bookwell-calendly",
      1,
      value.clinicId,
      value.practitionerId,
      purpose,
    ]),
  );
}
async function key(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) fail();
  return crypto.subtle.importKey(
    "raw",
    Uint8Array.from(value.match(/../g), (x) => parseInt(x, 16)),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function sealSecretRecord(secretKey, scope, purpose, record) {
  const additionalData = context(scope, purpose);
  let plain;
  try {
    plain = encoder.encode(JSON.stringify(record));
  } catch {
    fail();
  }
  if (
    !plain ||
    plain.length > 16384 ||
    !record ||
    typeof record !== "object" ||
    Array.isArray(record)
  )
    fail();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData, tagLength: 128 },
    await key(secretKey),
    plain,
  );
  return {
    version: 1,
    iv: b64(iv),
    ciphertext: b64(new Uint8Array(encrypted)),
  };
}
export async function openSecretRecord(secretKey, scope, purpose, envelope) {
  try {
    if (
      !envelope ||
      envelope.version !== 1 ||
      Object.keys(envelope).sort().join(",") !== "ciphertext,iv,version"
    )
      fail();
    const iv = decode(envelope.iv),
      ciphertext = decode(envelope.ciphertext);
    if (iv.length !== 12 || ciphertext.length < 18) fail();
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: context(scope, purpose),
        tagLength: 128,
      },
      await key(secretKey),
      ciphertext,
    );
    if (plain.byteLength > 16384) fail();
    const value = JSON.parse(decoder.decode(plain));
    if (!value || typeof value !== "object" || Array.isArray(value)) fail();
    return value;
  } catch {
    fail();
  }
}
export async function pkceChallenge(verifier) {
  if (
    typeof verifier !== "string" ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  )
    fail();
  return b64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(verifier)),
    ),
  );
}
export async function hashOAuthState(state) {
  if (
    typeof state !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    decode(state).length !== 32
  )
    fail();
  return b64(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(state)),
    ),
  );
}
export function newBrowserBinding() {
  return b64(crypto.getRandomValues(new Uint8Array(32)));
}
export async function hashBrowserBinding(binding) {
  await hashOAuthState(binding);
  return b64(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        encoder.encode("bookwell:calendly:browser:" + binding),
      ),
    ),
  );
}
export async function buildAuthorizationUrl({ clientId, state, verifier }) {
  if (typeof clientId !== "string" || !/^[A-Za-z0-9_-]{8,256}$/.test(clientId))
    fail();
  await hashOAuthState(state);
  const url = new URL("https://auth.calendly.com/oauth/authorize");
  for (const [name, value] of Object.entries({
    client_id: clientId,
    response_type: "code",
    redirect_uri: callback,
    code_challenge_method: "S256",
    code_challenge: await pkceChallenge(verifier),
    scope: "users:read",
    state,
  }))
    url.searchParams.set(name, value);
  return url.href;
}
export async function createAuthorizationAttempt({
  clientId,
  secretKey,
  scope,
  now = Date.now(),
}) {
  context(scope, "oauth_attempt");
  if (
    !Number.isSafeInteger(now) ||
    now < 1 ||
    now > Number.MAX_SAFE_INTEGER - 600000
  )
    fail();
  const state = newBrowserBinding(),
    verifier = newBrowserBinding();
  return {
    authorizationUrl: await buildAuthorizationUrl({
      clientId,
      state,
      verifier,
    }),
    stateHash: await hashOAuthState(state),
    expiresAt: now + 600000,
    sealedVerifier: await sealSecretRecord(secretKey, scope, "oauth_attempt", {
      verifier,
      state,
    }),
  };
}
