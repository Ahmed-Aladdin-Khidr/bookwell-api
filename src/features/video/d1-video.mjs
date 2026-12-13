import validateRequest from "@aladdin/bookwell-contract/validators/video-request";
import validateAdmission from "@aladdin/bookwell-contract/validators/video-admission";
import validateEnd from "@aladdin/bookwell-contract/validators/video-end";
import validateSignal from "@aladdin/bookwell-contract/validators/video-signal-create";
import validateSession from "@aladdin/bookwell-contract/validators/video-session";
import { ApiFailure } from "../../errors.mjs";
import { validateVideoPayload } from "./signal-payload.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const live = `a.patient_id=v.patient_id AND s.practitioner_id=v.clinician_id AND a.kind='video'
 AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=v.clinician_id AND m.role IN ('practitioner','dentist'))
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash IN (a.patient_identity_hash,s.practitioner_identity_hash))`;
const join =
  "FROM video_sessions v JOIN appointments a ON a.id=v.appointment_id JOIN appointment_slots s ON s.id=a.slot_id";
const columns =
  "v.*,a.clinic_id,a.status AS appointment_status,a.starts_at,a.ends_at,a.patient_identity_hash,s.practitioner_identity_hash";
export async function expireVideoSessions(database, now = Date.now()) {
  return database
    .prepare(
      `UPDATE video_sessions AS v SET state='expired',ended_at=MAX(?,requested_at,COALESCE(admitted_at,requested_at)) WHERE state IN ('waiting','admitted') AND(expires_at<=? OR NOT EXISTS(SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=v.appointment_id AND ${live} AND ((v.state='waiting' AND a.status='scheduled') OR(v.state='admitted' AND a.status='in_consultation' AND a.consulting_practitioner_id=v.clinician_id))))`,
    )
    .bind(now, now)
    .run();
}
export function d1Video(database, { readUser, assertActive, now = Date.now }) {
  const clean = () => expireVideoSessions(database, now());
  const denied = () => new ApiFailure("video_not_found", 404);
  const conflict = () => new ApiFailure("video_conflict", 409);
  async function actor(identity) {
    const user = await readUser(identity),
      hash = await assertActive(identity);
    return { id: user.id, hash };
  }
  function checkId(id) {
    if (typeof id !== "string" || !uuid.test(id)) throw denied();
  }
  function participantSql(role) {
    return role === "patient"
      ? "v.patient_id=? AND a.patient_identity_hash=?"
      : "v.clinician_id=? AND s.practitioner_identity_hash=?";
  }
  async function owned(identity, id, clinicId) {
    checkId(id);
    const user = await actor(identity);
    const row = await database
      .prepare(
        `SELECT ${columns} ${join} WHERE v.id=? AND ${live} AND((v.patient_id=? AND a.patient_identity_hash=?) OR(v.clinician_id=? AND s.practitioner_identity_hash=?))`,
      )
      .bind(id, user.id, user.hash, user.id, user.hash)
      .first();
    await assertActive(identity);
    if (
      !row ||
      row.patient_id === row.clinician_id ||
      (clinicId != null &&
        (row.clinic_id !== clinicId || user.id !== row.clinician_id))
    )
      throw denied();
    return {
      row,
      user,
      role: user.id === row.patient_id ? "patient" : "clinician",
    };
  }
  function projection({ row, role }) {
    const active = row.state === "admitted" && row.expires_at > now();
    const result = {
      sessionId: row.id,
      epoch: row.epoch,
      state: row.state,
      participant: role,
      expiresAt: row.expires_at,
      canAdmit: role === "clinician" && row.state === "waiting",
      canSignal: active,
      connectivity: "direct_only",
      iceServers: active
        ? [
            {
              urls: ["stun:stun.cloudflare.com:3478"],
              username: null,
              credential: null,
            },
          ]
        : [],
      generatedAt: now(),
      refreshAfterSeconds: 3,
    };
    if (!validateSession(result))
      throw new ApiFailure("temporarily_unavailable", 503);
    return result;
  }
  async function read(identity, id, clinicId) {
    const first = await owned(identity, id, clinicId);
    const current = await owned(identity, id, clinicId);
    if (first.role !== current.role) throw denied();
    return projection(current);
  }
  async function appointment(identity, id, clinicId, role) {
    checkId(id);
    if (clinicId != null && (!Number.isSafeInteger(clinicId) || clinicId < 1))
      throw new ApiFailure("invalid_clinic", 400);
    const user = await actor(identity);
    const condition =
      role === "patient"
        ? "a.patient_id=? AND a.patient_identity_hash=?"
        : "s.practitioner_id=? AND s.practitioner_identity_hash=?";
    const row = await database
      .prepare(
        `SELECT a.*,s.practitioner_id FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=? AND a.kind='video' AND ${condition} AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=s.practitioner_id AND m.role IN ('practitioner','dentist')) AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash IN (a.patient_identity_hash,s.practitioner_identity_hash))`,
      )
      .bind(id, user.id, user.hash)
      .first();
    await assertActive(identity);
    if (
      !row ||
      row.patient_id === row.practitioner_id ||
      (clinicId != null && row.clinic_id !== clinicId)
    )
      throw denied();
    return { row, user };
  }
  async function latest(identity, id, clinicId, role) {
    await appointment(identity, id, clinicId, role);
    const row = await database
      .prepare(
        "SELECT id FROM video_sessions WHERE appointment_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .bind(id)
      .first();
    if (!row) {
      await appointment(identity, id, clinicId, role);
      throw new ApiFailure("video_not_requested", 404);
    }
    return owned(identity, row.id, clinicId);
  }
  function constrained(error) {
    return /constraint|video_.*conflict|consultation_.*conflict/i.test(
      String(error?.message),
    );
  }
  async function signalAccess(identity, id, epoch) {
    const current = await owned(identity, id);
    if (
      current.row.epoch !== epoch ||
      current.row.state !== "admitted" ||
      current.row.expires_at <= now()
    )
      throw conflict();
    return current;
  }
  return {
    async requestVideoConsultation(identity, id, input) {
      if (!validateRequest(input))
        throw new ApiFailure("invalid_video_request", 400);
      await clean();
      const { row: a, user } = await appointment(identity, id, null, "patient");
      const replay = await database
        .prepare(
          "SELECT id,appointment_id FROM video_sessions WHERE patient_id=? AND request_key=?",
        )
        .bind(user.id, input.requestId)
        .first();
      if (replay) {
        if (replay.appointment_id !== id) throw conflict();
        return read(identity, replay.id);
      }
      const stamp = now();
      if (
        a.status !== "scheduled" ||
        stamp < a.starts_at - 900000 ||
        stamp >= a.ends_at + 900000
      )
        throw new ApiFailure("video_unavailable", 409);
      const sessionId = crypto.randomUUID(),
        epoch = crypto.randomUUID(),
        expires = Math.min(stamp + 900000, a.ends_at + 900000);
      try {
        await database
          .prepare(
            `INSERT INTO video_sessions(id,appointment_id,patient_id,clinician_id,request_key,epoch,state,requested_at,expires_at) SELECT ?,a.id,a.patient_id,s.practitioner_id,?,?,'waiting',?,? FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=? AND a.patient_id=? AND a.patient_identity_hash=?`,
          )
          .bind(
            sessionId,
            input.requestId,
            epoch,
            stamp,
            expires,
            id,
            user.id,
            user.hash,
          )
          .run();
      } catch (error) {
        if (constrained(error)) {
          const again = await database
            .prepare(
              "SELECT id,appointment_id FROM video_sessions WHERE patient_id=? AND request_key=?",
            )
            .bind(user.id, input.requestId)
            .first();
          if (again?.appointment_id === id) return read(identity, again.id);
          throw conflict();
        }
        throw error;
      }
      return read(identity, sessionId);
    },
    async getMyVideoConsultation(identity, id) {
      await clean();
      const current = await latest(identity, id, null, "patient");
      return read(identity, current.row.id);
    },
    async getClinicVideoConsultation(identity, clinicId, id) {
      await clean();
      const current = await latest(identity, id, clinicId, "clinician");
      return read(identity, current.row.id, clinicId);
    },
    async getVideoSession(identity, id) {
      await clean();
      return read(identity, id);
    },
    async admitVideoConsultation(identity, clinicId, id, input) {
      if (!validateAdmission(input))
        throw new ApiFailure("invalid_video_admission", 400);
      await clean();
      const current = await latest(identity, id, clinicId, "clinician"),
        { row, user } = current;
      if (
        row.admission_request_key === input.requestId &&
        row.prior_epoch === input.epoch
      )
        return read(identity, row.id, clinicId);
      const stamp = now();
      if (
        row.state !== "waiting" ||
        row.epoch !== input.epoch ||
        row.expires_at <= stamp ||
        stamp >= row.ends_at + 900000
      )
        throw conflict();
      try {
        await database
          .prepare(
            `UPDATE video_sessions AS v SET state='admitted',prior_epoch=epoch,epoch=?,admission_request_key=?,admitted_at=?,expires_at=? WHERE id=? AND state='waiting' AND epoch=? AND expires_at>? AND EXISTS(SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=v.appointment_id AND ${live} AND ${participantSql("clinician")})`,
          )
          .bind(
            crypto.randomUUID(),
            input.requestId,
            stamp,
            Math.min(stamp + 3600000, row.ends_at + 900000),
            row.id,
            input.epoch,
            stamp,
            user.id,
            user.hash,
          )
          .run();
      } catch (error) {
        if (
          String(error?.message).includes(
            "appointments.consulting_practitioner_id",
          )
        )
          throw new ApiFailure("clinician_busy", 409);
        if (constrained(error)) throw conflict();
        throw error;
      }
      const updated = await owned(identity, row.id, clinicId);
      if (
        updated.row.admission_request_key !== input.requestId ||
        updated.row.prior_epoch !== input.epoch
      )
        throw conflict();
      return read(identity, row.id, clinicId);
    },
    async endVideoConsultation(identity, id, input) {
      if (!validateEnd(input)) throw new ApiFailure("invalid_video_end", 400);
      await clean();
      const { row, user, role } = await owned(identity, id);
      if (row.epoch !== input.epoch) throw conflict();
      if (["ended", "expired"].includes(row.state)) return read(identity, id);
      const stamp = now();
      if (stamp < Math.max(row.requested_at, row.admitted_at || 0))
        throw conflict();
      await database
        .prepare(
          `UPDATE video_sessions AS v SET state='ended',ended_at=? WHERE id=? AND epoch=? AND state IN ('waiting','admitted') AND EXISTS(SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=v.appointment_id AND ${live} AND ${participantSql(role)})`,
        )
        .bind(stamp, id, input.epoch, user.id, user.hash)
        .run();
      const updated = await owned(identity, id);
      if (updated.row.state !== "ended") throw conflict();
      return read(identity, id);
    },
    async sendVideoSignal(identity, id, input) {
      if (!validateSignal(input))
        throw new ApiFailure("invalid_video_signal", 400);
      validateVideoPayload(input.kind, input.payload);
      await clean();
      const { row, user, role } = await signalAccess(identity, id, input.epoch);
      const existing = () =>
        database
          .prepare(
            "SELECT id,kind,payload FROM video_signals WHERE session_id=? AND epoch=? AND sender_id=? AND client_id=?",
          )
          .bind(id, input.epoch, user.id, input.clientId)
          .first();
      let saved = await existing();
      if (!saved) {
        try {
          await database
            .prepare(
              `INSERT INTO video_signals(session_id,epoch,sender_id,client_id,kind,payload,created_at) SELECT v.id,v.epoch,?,?,?, ?,? ${join} WHERE v.id=? AND v.epoch=? AND v.state='admitted' AND v.expires_at>? AND ${live} AND ${participantSql(role)}`,
            )
            .bind(
              user.id,
              input.clientId,
              input.kind,
              input.payload,
              now(),
              id,
              input.epoch,
              now(),
              user.id,
              user.hash,
            )
            .run();
        } catch (error) {
          if (!constrained(error)) throw error;
          if (!(await existing())) throw conflict();
        }
        saved = await existing();
      }
      await signalAccess(identity, id, input.epoch);
      if (
        !saved ||
        saved.kind !== input.kind ||
        saved.payload !== input.payload
      )
        throw conflict();
      return { id: saved.id, clientId: input.clientId, epoch: row.epoch };
    },
    async getVideoSignals(identity, id, options = {}) {
      if (
        !options ||
        typeof options !== "object" ||
        Array.isArray(options) ||
        Object.keys(options).some((key) => !["epoch", "after"].includes(key))
      )
        throw new ApiFailure("invalid_video_cursor", 400);
      const { epoch, after = 0 } = options;
      if (
        typeof epoch !== "string" ||
        !uuid.test(epoch) ||
        !Number.isSafeInteger(after) ||
        after < 0
      )
        throw new ApiFailure("invalid_video_cursor", 400);
      await clean();
      const current = await signalAccess(identity, id, epoch);
      const page = await database
        .prepare(
          "SELECT id,client_id AS clientId,epoch,kind,payload FROM video_signals WHERE session_id=? AND epoch=? AND sender_id!=? AND id>? ORDER BY id LIMIT 50",
        )
        .bind(id, epoch, current.user.id, after)
        .all();
      await signalAccess(identity, id, epoch);
      const signals = page.results;
      return {
        signals,
        nextAfter: signals.at(-1)?.id ?? after,
        generatedAt: now(),
      };
    },
  };
}
