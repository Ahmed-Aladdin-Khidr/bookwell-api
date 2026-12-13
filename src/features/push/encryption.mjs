import { Buffer } from "node:buffer";
// Server-only encrypted delivery capabilities, bound to actor/device/version.
const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf-8", { fatal: true });
const fail = () => {
  throw Error("push_delivery_security_failed");
};
function aad(context) {
  if (
    !context ||
    !Number.isSafeInteger(context.accountId) ||
    context.accountId < 1 ||
    !Number.isSafeInteger(context.version) ||
    context.version < 1 ||
    !["webpush", "fcm"].includes(context.transport) ||
    typeof context.installationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      context.installationId,
    )
  )
    fail();
  return encoder.encode(
    JSON.stringify([
      "bookwell-push",
      1,
      context.accountId,
      context.installationId,
      context.transport,
      context.version,
    ]),
  );
}
async function key(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail();
  return crypto.subtle.importKey(
    "raw",
    Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16)),
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function sealPushDelivery(secret, context, value) {
  const plain = encoder.encode(JSON.stringify(value));
  if (plain.length > 12288) fail();
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(context) },
      await key(secret),
      plain,
    );
  return JSON.stringify({
    version: 1,
    iv: Buffer.from(iv).toString("base64url"),
    ciphertext: Buffer.from(cipher).toString("base64url"),
  });
}
export async function openPushDelivery(secret, context, sealed) {
  try {
    if (typeof sealed !== "string" || sealed.length > 20000) fail();
    const packet = JSON.parse(sealed);
    if (
      Object.keys(packet).sort().join(",") !== "ciphertext,iv,version" ||
      packet.version !== 1 ||
      typeof packet.iv !== "string" ||
      typeof packet.ciphertext !== "string" ||
      !/^[A-Za-z0-9_-]{16}$/.test(packet.iv) ||
      !/^[A-Za-z0-9_-]+$/.test(packet.ciphertext)
    )
      fail();
    const iv = Buffer.from(packet.iv, "base64url"),
      cipher = Buffer.from(packet.ciphertext, "base64url");
    if (
      iv.length !== 12 ||
      cipher.length < 17 ||
      cipher.length > 12304 ||
      iv.toString("base64url") !== packet.iv ||
      cipher.toString("base64url") !== packet.ciphertext
    )
      fail();
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: aad(context) },
      await key(secret),
      cipher,
    );
    return JSON.parse(decoder.decode(plain));
  } catch {
    fail();
  }
}
