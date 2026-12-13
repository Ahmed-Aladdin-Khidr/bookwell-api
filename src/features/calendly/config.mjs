// Feature activation is separate from general account and deployment activation.
export function calendlyBindingsReady(env) {
  return (
    env?.CALENDLY_CONNECTION_ENABLED === "true" &&
    env?.ACCOUNT_API_ENABLED === "true" &&
    typeof env.CALENDLY_CLIENT_ID === "string" &&
    /^[A-Za-z0-9_-]{8,256}$/.test(env.CALENDLY_CLIENT_ID) &&
    typeof env.CALENDLY_CLIENT_SECRET === "string" &&
    /^[\x21-\x7E]{16,4096}$/.test(env.CALENDLY_CLIENT_SECRET) &&
    typeof env.CALENDLY_TOKEN_KEY === "string" &&
    /^[0-9a-f]{64}$/.test(env.CALENDLY_TOKEN_KEY)
  );
}
export function calendlyOptions(env) {
  return calendlyBindingsReady(env)
    ? {
        clientId: env.CALENDLY_CLIENT_ID,
        clientSecret: env.CALENDLY_CLIENT_SECRET,
        secretKey: env.CALENDLY_TOKEN_KEY,
      }
    : undefined;
}
