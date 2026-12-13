import { Buffer } from "node:buffer";
import { ApiFailure } from "../../errors.mjs";
const denied = () => new ApiFailure("invalid_push_subscription", 400);
export function safePushEndpoint(value) {
  if (typeof value !== "string" || value.length > 2048) throw denied();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw denied();
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    url.href !== value
  )
    throw denied();
  const allowed =
    (url.hostname === "fcm.googleapis.com" &&
      /^\/fcm\/send\/[A-Za-z0-9_:.\-]+$/.test(url.pathname)) ||
    (url.hostname === "updates.push.services.mozilla.com" &&
      /^\/wpush\/v2\/[A-Za-z0-9_\-]+$/.test(url.pathname)) ||
    (url.hostname === "web.push.apple.com" &&
      /^\/[A-Za-z0-9_\-]+$/.test(url.pathname));
  if (!allowed) throw denied();
  return url.href;
}
export function decodePushKey(value, length) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length > 128
  )
    throw denied();
  let bytes;
  try {
    bytes = Buffer.from(value, "base64url");
  } catch {
    throw denied();
  }
  if (bytes.length !== length || bytes.toString("base64url") !== value)
    throw denied();
  return bytes;
}
export async function checkedWebSubscription(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).sort().join(",") !== "endpoint,keys" ||
    !value.keys ||
    Object.keys(value.keys).sort().join(",") !== "auth,p256dh"
  )
    throw denied();
  const endpoint = safePushEndpoint(value.endpoint),
    publicKey = decodePushKey(value.keys.p256dh, 65);
  decodePushKey(value.keys.auth, 16);
  if (publicKey[0] !== 4) throw denied();
  try {
    await crypto.subtle.importKey(
      "raw",
      publicKey,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
  } catch {
    throw denied();
  }
  return {
    endpoint,
    keys: { p256dh: value.keys.p256dh, auth: value.keys.auth },
  };
}
export function checkedAndroidToken(value) {
  if (
    typeof value !== "string" ||
    value.length < 32 ||
    value.length > 4096 ||
    !/^[A-Za-z0-9_:.\-]+$/.test(value)
  )
    throw denied();
  return value;
}
export function genericPushPayload(language) {
  if (!["en", "ar"].includes(language)) throw denied();
  return {
    title: "Bookwell",
    body:
      language === "ar"
        ? "لديك تحديث في Bookwell. افتح التطبيق للاطلاع على التفاصيل."
        : "You have an update in Bookwell. Open the app to view details.",
    url: "https://app.bookwell.aladdinpop.com/app/",
    tag: "bookwell-update",
  };
}
