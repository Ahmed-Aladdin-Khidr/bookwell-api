import { createPushSender } from "./sender.mjs";
let cachedKey = null,
  cached = null;
export function pushOptions(env) {
  if (
    env?.ACCOUNT_API_ENABLED !== "true" ||
    env?.PUSH_ENABLED !== "true" ||
    typeof env.PUSH_STORAGE_KEY !== "string" ||
    !/^[a-f0-9]{64}$/.test(env.PUSH_STORAGE_KEY)
  )
    return undefined;
  const key = JSON.stringify([
    env.PUSH_STORAGE_KEY,
    env.PUSH_VAPID_PUBLIC_KEY,
    env.PUSH_VAPID_PRIVATE_KEY,
    env.PUSH_FCM_PRIVATE_KEY,
  ]);
  if (cachedKey === key) return cached;
  const sender = createPushSender({
    vapid: {
      subject: "mailto:ahmed3laa3132@gmail.com",
      publicKey: env.PUSH_VAPID_PUBLIC_KEY,
      privateKey: env.PUSH_VAPID_PRIVATE_KEY,
    },
    serviceAccount: {
      clientEmail:
        "bookwell-notifications@bookwell-77703.iam.gserviceaccount.com",
      privateKey: env.PUSH_FCM_PRIVATE_KEY,
    },
  });
  cachedKey = key;
  cached = { secret: env.PUSH_STORAGE_KEY, sender };
  return cached;
}
