// Keys stay inside the edge rate-limit service, never D1, telemetry or logs.
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}
export function accountBindingsReady(env) {
  return typeof env?.PRIVATE_REQUEST_RATE_LIMITER?.limit === 'function' && typeof env?.ACCOUNT_WRITE_RATE_LIMITER?.limit === 'function';
}
export function cloudflareAccountLimiter(env) {
  return async (request, phase, identity) => {
    if (!accountBindingsReady(env)) throw Error('account_limits_unavailable');
    if (phase === 'request') {
      // Cloudflare overwrites this header at the edge. Never trust forwarded-for fallbacks.
      const ip = request.headers.get('cf-connecting-ip');
      if (!ip || !/^[0-9a-f:.]{3,64}$/i.test(ip)) return false;
      return (await env.PRIVATE_REQUEST_RATE_LIMITER.limit({key: 'bookwell-api:ip:' + await digest(ip)})).success === true;
    }
    if (phase === 'write') {
      const uid = identity?.uid;
      if (typeof uid !== 'string' || !uid || uid.length > 128) return false;
      return (await env.ACCOUNT_WRITE_RATE_LIMITER.limit({key: 'bookwell-api:uid:' + await digest(uid)})).success === true;
    }
    throw Error('invalid_limit_phase');
  };
}
