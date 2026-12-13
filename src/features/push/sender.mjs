import { Buffer } from "node:buffer";
import { generateRequestDetails } from "web-push";
import { createECDH, createPrivateKey } from "node:crypto";
import { SignJWT, importPKCS8 } from "jose";
import {
  checkedWebSubscription,
  checkedAndroidToken,
  genericPushPayload,
} from "./policy.mjs";
export class PushDeliveryError extends Error {
  constructor(
    code,
    { invalidSubscription = false, retryAfterSeconds = 30 } = {},
  ) {
    super(code);
    this.code = code;
    this.invalidSubscription = invalidSubscription;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
const oauthUrl = "https://oauth2.googleapis.com/token",
  fcmUrl =
    "https://fcm.googleapis.com/v1/projects/bookwell-77703/messages:send";
function retry(response) {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0
    ? Math.min(3600, Math.max(5, Math.ceil(value)))
    : 30;
}
async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new PushDeliveryError("push_provider_unavailable");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) {
        await reader.cancel();
        throw new PushDeliveryError("push_provider_unavailable");
      }
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new PushDeliveryError("push_provider_unavailable");
  } finally {
    reader.releaseLock();
  }
}
export function createPushSender({
  vapid,
  serviceAccount,
  fetcher = fetch,
  now = Date.now,
} = {}) {
  let webAvailable = false;
  if (vapid) {
    try {
      if (
        !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(vapid.subject) ||
        !/^[A-Za-z0-9_-]{87}$/.test(vapid.publicKey) ||
        !/^[A-Za-z0-9_-]{43}$/.test(vapid.privateKey)
      )
        throw Error();
      const pair = createECDH("prime256v1");
      const privateBytes = Buffer.from(vapid.privateKey, "base64url");
      if (privateBytes.toString("base64url") !== vapid.privateKey)
        throw Error();
      pair.setPrivateKey(privateBytes);
      webAvailable =
        pair.getPublicKey().toString("base64url") === vapid.publicKey;
    } catch {
      webAvailable = false;
    }
  }
  let androidAvailable = false;
  try {
    if (
      serviceAccount?.clientEmail ===
        "bookwell-notifications@bookwell-77703.iam.gserviceaccount.com" &&
      typeof serviceAccount.privateKey === "string" &&
      serviceAccount.privateKey.length < 16384
    ) {
      const signingKey = createPrivateKey(serviceAccount.privateKey);
      androidAvailable =
        signingKey.asymmetricKeyType === "rsa" &&
        signingKey.asymmetricKeyDetails.modulusLength >= 2048;
    }
  } catch {
    androidAvailable = false;
  }
  let accessToken = null,
    tokenExpires = 0,
    pendingToken = null;
  async function providerFetch(url, options) {
    try {
      return await fetcher(url, {
        ...options,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new PushDeliveryError("push_provider_unavailable");
    }
  }
  async function googleToken() {
    if (accessToken && tokenExpires > now()) return accessToken;
    if (pendingToken) return pendingToken;
    pendingToken = (async () => {
      try {
        const key = await importPKCS8(serviceAccount.privateKey, "RS256"),
          iat = Math.floor(now() / 1000);
        const assertion = await new SignJWT({
          scope: "https://www.googleapis.com/auth/firebase.messaging",
        })
          .setProtectedHeader({ alg: "RS256", typ: "JWT" })
          .setIssuer(serviceAccount.clientEmail)
          .setAudience(oauthUrl)
          .setIssuedAt(iat)
          .setExpirationTime(iat + 3600)
          .sign(key);
        const response = await providerFetch(oauthUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
          }),
        });
        if (!response.ok)
          throw new PushDeliveryError(
            response.status === 429
              ? "push_rate_limited"
              : "push_provider_unavailable",
            { retryAfterSeconds: retry(response) },
          );
        const value = await boundedJson(response);
        if (
          typeof value.access_token !== "string" ||
          value.access_token.length < 16 ||
          value.access_token.length > 4096 ||
          !/^[A-Za-z0-9\-._~+/]+=*$/.test(value.access_token) ||
          !Number.isInteger(value.expires_in) ||
          value.expires_in < 60 ||
          value.expires_in > 3600
        )
          throw new PushDeliveryError("push_provider_unavailable");
        accessToken = value.access_token;
        tokenExpires = now() + Math.max(0, value.expires_in - 60) * 1000;
        return accessToken;
      } catch (error) {
        if (error instanceof PushDeliveryError) throw error;
        throw new PushDeliveryError("push_provider_unavailable");
      } finally {
        pendingToken = null;
      }
    })();
    return pendingToken;
  }
  return {
    webAvailable,
    androidAvailable: Boolean(androidAvailable),
    vapidPublicKey: webAvailable ? vapid.publicKey : null,
    async web(subscription, language) {
      if (!webAvailable) throw new PushDeliveryError("push_not_configured");
      const checked = await checkedWebSubscription(subscription);
      let details;
      try {
        details = generateRequestDetails(
          checked,
          JSON.stringify(genericPushPayload(language)),
          {
            vapidDetails: vapid,
            TTL: 300,
            contentEncoding: "aes128gcm",
            urgency: "normal",
            topic: "bookwell_update",
          },
        );
      } catch {
        throw new PushDeliveryError("push_invalid_subscription", {
          invalidSubscription: true,
        });
      }
      if (details.endpoint !== checked.endpoint || details.method !== "POST")
        throw new PushDeliveryError("push_provider_unavailable");
      const response = await providerFetch(checked.endpoint, {
        method: "POST",
        headers: details.headers,
        body: details.body,
      });
      if (response.ok) return { accepted: true };
      if ([404, 410].includes(response.status))
        throw new PushDeliveryError("push_invalid_subscription", {
          invalidSubscription: true,
        });
      throw new PushDeliveryError(
        response.status === 429
          ? "push_rate_limited"
          : "push_provider_unavailable",
        { retryAfterSeconds: retry(response) },
      );
    },
    async android(token, language) {
      if (!androidAvailable) throw new PushDeliveryError("push_not_configured");
      checkedAndroidToken(token);
      const payload = genericPushPayload(language),
        bearer = await googleToken();
      const response = await providerFetch(fcmUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + bearer,
        },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: payload.title, body: payload.body },
            data: { screen: "notifications" },
            android: {
              priority: "high",
              ttl: "300s",
              notification: { tag: "bookwell-update", visibility: "PRIVATE" },
            },
          },
        }),
      });
      if (response.ok) return { accepted: true };
      if (response.status === 401) {
        accessToken = null;
        tokenExpires = 0;
      }
      const body = await boundedJson(response);
      const invalid =
        body.error?.details?.some(
          (detail) =>
            detail["@type"] ===
              "type.googleapis.com/google.firebase.fcm.v1.FcmError" &&
            detail.errorCode === "UNREGISTERED",
        ) === true;
      if (invalid)
        throw new PushDeliveryError("push_invalid_subscription", {
          invalidSubscription: true,
        });
      throw new PushDeliveryError(
        response.status === 429
          ? "push_rate_limited"
          : "push_provider_unavailable",
        { retryAfterSeconds: retry(response) },
      );
    },
  };
}
