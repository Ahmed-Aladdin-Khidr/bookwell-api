import { ApiFailure } from "../../errors.mjs";
import { newBrowserBinding, hashBrowserBinding } from "./oauth-security.mjs";
const name = "__Host-bookwell_calendly";
const unavailable = () =>
  new ApiFailure("calendly_browser_binding_required", 409);
export async function readBrowserBinding(request, { create = false } = {}) {
  const cookie = request.headers.get("cookie") || "";
  if (cookie.length > 8192) throw unavailable();
  const matches = cookie
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + "="));
  if (matches.length > 1) throw unavailable();
  let value = matches.length ? matches[0].slice(name.length + 1) : null;
  if (!value) {
    if (!create) throw unavailable();
    value = newBrowserBinding();
  }
  let hash;
  try {
    hash = await hashBrowserBinding(value);
  } catch {
    throw unavailable();
  }
  return {
    hash,
    setCookie: create
      ? `${name}=${value}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`
      : null,
  };
}
export function assertIntegrationOrigin(request) {
  if (request.headers.get("origin") !== "https://app.booking.aladdinpop.com")
    throw new ApiFailure("calendly_origin_required", 403);
}
