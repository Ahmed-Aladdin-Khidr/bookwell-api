const fixed = new Map([
  ["/v1/directory", { kind: "directoryList", methods: ["GET"] }],
  ["/v1/health", { kind: "health", methods: ["GET"] }],
  ["/v1/events", { kind: "events", methods: ["POST"] }],
  ["/v1/session", { kind: "session", methods: ["POST"] }],
  ["/v1/me", { kind: "me", methods: ["GET", "PATCH"] }],
  ["/v1/clinics", { kind: "clinics", methods: ["POST"] }],
  ["/v1/invitations/preview", { kind: "previewInvitation", methods: ["POST"] }],
  ["/v1/invitations/accept", { kind: "acceptInvitation", methods: ["POST"] }],
]);
export function resolveRoute(path) {
  if (fixed.has(path)) return fixed.get(path);
  const publicMatch =
    /^\/v1\/directory\/(clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
      path,
    );
  if (publicMatch)
    return { kind: "publicClinic", slug: publicMatch[1], methods: ["GET"] };
  const match =
    /^\/v1\/clinics\/([1-9][0-9]{0,15})\/(staff|invitations|directory)(?:\/([0-9a-f-]+))?$/.exec(
      path,
    );
  if (!match) return null;
  const clinicId = Number(match[1]);
  if (!Number.isSafeInteger(clinicId)) return null;
  if (match[2] === "directory")
    return match[3]
      ? null
      : { kind: "directorySettings", clinicId, methods: ["GET", "PATCH"] };
  if (match[2] === "staff") {
    if (!match[3]) return { kind: "staff", clinicId, methods: ["GET"] };
    if (!/^[1-9][0-9]{0,15}$/.test(match[3])) return null;
    const accountId = Number(match[3]);
    return Number.isSafeInteger(accountId)
      ? { kind: "removeStaff", clinicId, accountId, methods: ["DELETE"] }
      : null;
  }
  if (!match[3])
    return { kind: "invitations", clinicId, methods: ["GET", "POST"] };
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
    match[3],
  )
    ? {
        kind: "revokeInvitation",
        clinicId,
        invitationId: match[3],
        methods: ["DELETE"],
      }
    : null;
}
