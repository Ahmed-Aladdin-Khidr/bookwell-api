import { verifyFirebaseIdentity } from "./firebase-identity.mjs";
import { ApiFailure } from "../../errors.mjs";
const credentialErrors = new Set([
  "INVALID_ID_TOKEN",
  "TOKEN_EXPIRED",
  "USER_DISABLED",
  "USER_NOT_FOUND",
  "CREDENTIAL_TOO_OLD_LOGIN_AGAIN",
]);
const unavailable = () => new ApiFailure("temporarily_unavailable", 503);
/** A signed token alone does not prove current account state. Never cache a positive lookup. */
export function createLiveFirebaseVerifier({
  apiKey,
  verifyToken = verifyFirebaseIdentity,
  fetchApi = fetch,
} = {}) {
  return async (token) => {
    if (typeof apiKey !== "string" || !/^AIza[A-Za-z0-9_-]{35}$/.test(apiKey))
      throw new ApiFailure("service_not_ready", 503);
    const identity = await verifyToken(token);
    const url = new URL(
      "https://identitytoolkit.googleapis.com/v1/accounts:lookup",
    );
    url.searchParams.set("key", apiKey);
    let response;
    try {
      response = await fetchApi(url.href, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idToken: token }),
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw unavailable();
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw unavailable();
    }
    if (!response.ok) {
      if (
        response.status === 400 &&
        credentialErrors.has(payload?.error?.message)
      )
        throw Error("invalid_identity");
      throw unavailable();
    }
    if (
      !Array.isArray(payload?.users) ||
      payload.users.length !== 1 ||
      !payload.users[0] ||
      typeof payload.users[0] !== "object"
    )
      throw unavailable();
    const user = payload.users[0];
    if (
      user.localId !== identity.uid ||
      user.disabled === true ||
      typeof user.email !== "string" ||
      user.email.trim().toLowerCase() !== identity.email.trim().toLowerCase()
    )
      throw Error("invalid_identity");
    if (
      typeof user.validSince !== "string" ||
      !/^\d{1,16}$/.test(user.validSince) ||
      !Number.isSafeInteger(Number(user.validSince))
    )
      throw unavailable();
    if (identity.authTime < Number(user.validSince))
      throw Error("invalid_identity");
    return {
      ...identity,
      emailVerified:
        identity.emailVerified === true && user.emailVerified === true,
    };
  };
}
