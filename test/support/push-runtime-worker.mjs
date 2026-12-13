import { Buffer } from "node:buffer";
import { generateVAPIDKeys } from "web-push";
import { createPushSender } from "../../src/features/push/sender.mjs";
import {
  sealPushDelivery,
  openPushDelivery,
} from "../../src/features/push/encryption.mjs";
export default {
  async fetch() {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-token",
      keys: {
        p256dh: Buffer.from(
          await crypto.subtle.exportKey("raw", pair.publicKey),
        ).toString("base64url"),
        auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
          "base64url",
        ),
      },
    };
    let encrypted = false;
    const sender = createPushSender({
      vapid: { ...generateVAPIDKeys(), subject: "mailto:test@example.invalid" },
      fetcher: async (url, options) => {
        encrypted =
          url === subscription.endpoint &&
          options.headers["Content-Encoding"] === "aes128gcm" &&
          options.headers.Authorization.startsWith("vapid ") &&
          options.body.byteLength > 100;
        return new Response(null, { status: 201 });
      },
    });
    const context = {
      accountId: 1,
      installationId: "12345678-1234-4234-8234-123456789abc",
      transport: "webpush",
      version: 1,
    };
    const secret = "a".repeat(64);
    const sealed = await sealPushDelivery(secret, context, subscription);
    const opened = await openPushDelivery(secret, context, sealed);
    const delivered = await sender.web(opened, "ar");
    return Response.json({
      runtime: "workerd",
      encrypted,
      accepted: delivered.accepted,
      privateStorage: !sealed.includes(subscription.endpoint),
      roundtrip: opened.endpoint === subscription.endpoint,
    });
  },
};
