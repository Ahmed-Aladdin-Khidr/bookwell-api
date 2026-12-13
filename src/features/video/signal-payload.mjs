import { ApiFailure } from "../../errors.mjs";
const bytes = new TextEncoder();
function address(value) {
  if (/^(?:[a-z0-9-]+\.)+local$/i.test(value) && value.length <= 253)
    return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value))
    return value
      .split(".")
      .every((part) => Number(part) <= 255 && String(Number(part)) === part);
  try {
    return (
      value.includes(":") &&
      new URL("https://[" + value + "]/").hostname.startsWith("[")
    );
  } catch {
    return false;
  }
}
function candidate(value) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    /[^\x20-\x7e]/.test(value)
  )
    return false;
  // An empty candidate is WebRTC's explicit end-of-candidates marker.
  if (value === "") return true;
  const tokens = value.split(" ");
  if (
    tokens.length < 8 ||
    (tokens.length - 8) % 2 !== 0 ||
    tokens.some((token) => token === "")
  )
    return false;
  const [foundation, component, transport, priority, host, port, typ, kind] =
    tokens;
  if (
    !/^candidate:[a-z0-9+/]{1,32}$/i.test(foundation) ||
    component !== "1" ||
    !/^(udp|tcp)$/i.test(transport) ||
    !/^(0|[1-9][0-9]{0,9})$/.test(priority) ||
    Number(priority) > 4294967295 ||
    !address(host) ||
    !/^[1-9][0-9]{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    typ !== "typ" ||
    !["host", "srflx", "prflx", "relay"].includes(kind)
  )
    return false;
  const extensions = new Map();
  for (let i = 8; i < tokens.length; i += 2) {
    if (
      !/^[a-z][a-z0-9-]{0,31}$/i.test(tokens[i]) ||
      tokens[i + 1].length > 256 ||
      extensions.has(tokens[i])
    )
      return false;
    extensions.set(tokens[i], tokens[i + 1]);
  }
  if (extensions.has("raddr") && !address(extensions.get("raddr")))
    return false;
  if (
    extensions.has("rport") &&
    (!/^\d{1,5}$/.test(extensions.get("rport")) ||
      Number(extensions.get("rport")) > 65535)
  )
    return false;
  if (
    transport.toLowerCase() === "tcp" &&
    !["active", "passive", "so"].includes(extensions.get("tcptype"))
  )
    return false;
  return true;
}
function ice(payload) {
  let value;
  try {
    value = JSON.parse(payload);
  } catch {
    return false;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const allowed = ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"];
  if (
    Object.keys(value).some((key) => !allowed.includes(key)) ||
    !Object.hasOwn(value, "candidate") ||
    !candidate(value.candidate)
  )
    return false;
  if (
    value.sdpMid != null &&
    (typeof value.sdpMid !== "string" ||
      !/^[a-z0-9_-]{1,32}$/i.test(value.sdpMid))
  )
    return false;
  if (
    value.sdpMLineIndex != null &&
    (!Number.isInteger(value.sdpMLineIndex) ||
      value.sdpMLineIndex < 0 ||
      value.sdpMLineIndex > 1)
  )
    return false;
  if (
    value.usernameFragment != null &&
    (typeof value.usernameFragment !== "string" ||
      !/^[a-z0-9+/]{1,256}$/i.test(value.usernameFragment))
  )
    return false;
  return (
    value.candidate === "" ||
    value.sdpMid != null ||
    value.sdpMLineIndex != null
  );
}
function sdp(kind, payload) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(payload)) return false;
  const lines = payload.split(/\r?\n/).filter(Boolean);
  if (
    lines.length > 1024 ||
    lines.some((line) => line.length > 4096 || !/^[a-z]=/.test(line)) ||
    lines[0] !== "v=0"
  )
    return false;
  const media = lines.filter((line) => line.startsWith("m="));
  if (
    !media.length ||
    media.length > 2 ||
    media.some(
      (line) =>
        !/^m=(audio|video) \d{1,5} UDP\/TLS\/RTP\/SAVPF (?:\d{1,3})(?: \d{1,3})*$/.test(
          line,
        ),
    )
  )
    return false;
  if (new Set(media.map((line) => line.split(" ")[0])).size !== media.length)
    return false;
  if (
    !lines.some((line) =>
      /^a=fingerprint:sha-256 (?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/i.test(line),
    )
  )
    return false;
  if (
    !lines.some((line) => /^a=ice-ufrag:[a-z0-9+/]{4,256}$/i.test(line)) ||
    !lines.some((line) => /^a=ice-pwd:[a-z0-9+/]{22,256}$/i.test(line))
  )
    return false;
  if (!lines.some((line) => /^a=setup:(actpass|active|passive)$/.test(line)))
    return false;
  if (kind === "answer" && lines.includes("a=setup:actpass")) return false;
  return true;
}
/** Semantic gate only: caller must additionally validate contract, participant, epoch,
 * expiry, offer/answer sequence and traffic budget atomically. Never log payloads. */
export function validateVideoPayload(kind, payload) {
  if (
    !["offer", "answer", "ice"].includes(kind) ||
    typeof payload !== "string" ||
    !payload.length ||
    bytes.encode(payload).byteLength > 65536 ||
    !(kind === "ice" ? ice(payload) : sdp(kind, payload))
  )
    throw new ApiFailure("invalid_video_signal", 400);
  return payload;
}
