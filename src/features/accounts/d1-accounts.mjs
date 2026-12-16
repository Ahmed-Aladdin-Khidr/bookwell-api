import { d1QueueControls } from "../queue/d1-queue-controls.mjs";
import { d1Office } from "../office/d1-office.mjs";
import { d1PushInstallations } from "../push/d1-installations.mjs";
import { d1CalendlyConnections } from "../calendly/d1-connections.mjs";
import { d1CalendlyCallback } from "../calendly/d1-oauth-callback.mjs";
import { d1Video } from "../video/d1-video.mjs";
import { d1Notifications } from "../notifications/d1-notifications.mjs";
import { d1StaffQueue } from "../queue/d1-staff-queue.mjs";
import { d1Queue } from "../queue/d1-queue.mjs";
import { d1Consultations } from "../consultations/d1-consultations.mjs";
import { d1Reception } from "../reception/d1-reception.mjs";
import { d1Appointments } from "../appointments/d1-appointments.mjs";
import { d1Availability } from "../availability/d1-availability.mjs";
import { directorySettings } from "../directory/d1-directory.mjs";
import { d1Staff } from "../staff/d1-staff.mjs";
import { d1Clinics } from "../clinics/d1-clinics.mjs";
import validateProfile from "@aladdin/bookwell-contract/validators/profile-update";
import { ApiFailure } from "../../errors.mjs";
export async function identityHash(uid) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("bookwell:deleted-identity:" + uid),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
export function d1Accounts(
  database,
  { invitationKey, now, calendly, push } = {},
) {
  async function assertActive(identity) {
    if (!identity?.uid || identity.emailVerified !== true)
      throw new ApiFailure("verification_required", 403);
    const hash = await identityHash(identity.uid);
    if (
      await database
        .prepare(
          "SELECT identity_hash FROM deleted_identities WHERE identity_hash = ?",
        )
        .bind(hash)
        .first()
    )
      throw new ApiFailure("identity_revoked", 403);
    return hash;
  }
  async function readUser(identity) {
    await assertActive(identity);
    const row = await database
      .prepare(
        "SELECT id,name,email,phone,language FROM accounts WHERE firebase_uid = ?",
      )
      .bind(identity.uid)
      .first();
    if (!row) throw new ApiFailure("account_not_found", 404);
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      language: row.language,
    };
  }
  const clinics = d1Clinics(database, { readUser, assertActive });
  const staff = d1Staff(database, {
    readUser,
    assertActive,
    invitationKey,
    now,
  });
  const appointments = d1Appointments(database, {
    readUser,
    assertActive,
    now,
  });
  const integration = calendly
    ? {
        ...d1CalendlyConnections(database, {
          readUser,
          assertActive,
          now,
          ...calendly,
        }),
        receiveCalendlyCallback: d1CalendlyCallback(database, {
          now,
          ...calendly,
        }),
      }
    : {};
  return {
    ...integration,
    ...(push
      ? d1PushInstallations(database, { readUser, assertActive, now, ...push })
      : {
          async getMyPushConfiguration(identity) {
            await readUser(identity);
            return {
              webAvailable: false,
              androidAvailable: false,
              vapidPublicKey: null,
            };
          },
        }),
    ...d1Video(database, { readUser, assertActive, now }),
    ...d1Notifications(database, { readUser, assertActive, now }),
    ...d1Queue(database, { readUser, assertActive, now }),
    ...d1StaffQueue(database, { readUser, assertActive, now }),
    ...d1Consultations(database, { readUser, assertActive, now }),
    ...d1QueueControls(database,{readUser,assertActive,now}),
    ...d1Office(database, {readUser,assertActive,now}),
    ...d1Reception(database, { readUser, assertActive, appointments, now }),
    ...staff,
    ...appointments,
    ...d1Availability(database, {
      readUser,
      assertActive,
      hashIdentity: identityHash,
      now,
    }),
    ...directorySettings(database, { readUser, assertActive }),
    createClinic: clinics.createClinic,
    async createSession(identity) {
      const hash = await assertActive(identity);
      if (
        typeof identity.email !== "string" ||
        !identity.email ||
        identity.email.length > 254
      )
        throw new ApiFailure("invalid_identity", 403);
      await database
        .prepare(
          "INSERT INTO accounts (firebase_uid,email,name) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash = ?) ON CONFLICT(firebase_uid) DO UPDATE SET email = excluded.email",
        )
        .bind(
          identity.uid,
          identity.email,
          typeof identity.name === "string"
            ? Array.from(identity.name).slice(0, 100).join("")
            : "",
          hash,
        )
        .run();
      const user = await readUser(identity);
      return { user, clinics: await clinics.memberships(user) };
    },
    async getAccount(identity) {
      const user = await readUser(identity);
      return { user, clinics: await clinics.memberships(user) };
    },
    async updateProfile(identity, body) {
      if (!validateProfile(body)) throw new ApiFailure("invalid_profile", 400);
      const profile = {
        ...body,
        name: body.name.trim(),
        phone: body.phone.trim(),
      };
      if (!validateProfile(profile))
        throw new ApiFailure("invalid_profile", 400);
      const user = await readUser(identity),
        hash = await identityHash(identity.uid);
      await database
        .prepare(
          "UPDATE accounts SET name = ?, phone = ?, language = ? WHERE id = ? AND firebase_uid = ? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash = ?)",
        )
        .bind(
          profile.name,
          profile.phone,
          profile.language,
          user.id,
          identity.uid,
          hash,
        )
        .run();
      return readUser(identity);
    },
  };
}
