import { d1StaffQueue } from "./d1-staff-queue.mjs";
import validateSettings from "@aladdin/bookwell-contract/validators/clinic-queue-settings";
import validateUpdate from "@aladdin/bookwell-contract/validators/clinic-queue-update";
import validateNext from "@aladdin/bookwell-contract/validators/clinic-queue-move-next";
import { createStaffAccess } from "../reception/staff-access.mjs";
import { clinicDayRange } from "./day-range.mjs";
import { ApiFailure } from "../../errors.mjs";
export function d1QueueControls(
  database,
  { readUser, assertActive, now = Date.now },
) {
  const staffQueue=d1StaffQueue(database,{readUser,assertActive,now});
  const { staffActor, recheck } = createStaffAccess(database, {
    readUser,
    assertActive,
  });
  async function settings(identity, clinicId) {
    const actor = await staffActor(identity, clinicId);
    const row = await database
      .prepare("SELECT queue_policy,queue_revision FROM clinics WHERE id=?")
      .bind(clinicId)
      .first();
    await recheck(identity, clinicId, actor);
    if (!row) throw new ApiFailure("clinic_not_found", 404);
    const result = {
      policy: row.queue_policy,
      revision: row.queue_revision,
      canEdit: actor.isOwner === 1,
    };
    if (!validateSettings(result))
      throw new ApiFailure("temporarily_unavailable", 503);
    return result;
  }
  async function command(identity, clinicId, input, kind) {
    if (!(kind === "settings" ? validateUpdate : validateNext)(input))
      throw new ApiFailure("invalid_queue_command", 400);
    const actor = await staffActor(identity, clinicId, true);
    if (kind === "settings" && !actor.isOwner)
      throw new ApiFailure("owner_required", 403);
    const intent = JSON.stringify(
      kind === "settings"
        ? {
            kind,
            policy: input.policy,
            expectedRevision: input.expectedRevision,
          }
        : {
            kind,
            source: input.source,
            appointmentId: input.appointmentId,
            expectedRevision: input.expectedRevision,
          },
    );
    async function replay() {
      const previous = await database
        .prepare(
          "SELECT intent_json FROM clinic_queue_commands WHERE clinic_id=? AND actor_id=? AND request_id=?",
        )
        .bind(clinicId, actor.id, input.requestId)
        .first();
      if (!previous) return false;
      if (previous.intent_json !== intent)
        throw new ApiFailure("idempotency_conflict", 409);
      return true;
    }
    if (await replay()) return settings(identity, clinicId);
    const clinic = await database
      .prepare("SELECT timezone FROM clinics WHERE id=?")
      .bind(clinicId)
      .first();
    if (!clinic) throw new ApiFailure("clinic_not_found", 404);
    const stamp = now(),
      range = clinicDayRange(stamp, clinic.timezone);
    try {
      await database
        .prepare(
          `INSERT INTO clinic_queue_commands(id,clinic_id,actor_id,actor_hash,request_id,intent_json,kind,policy,source,appointment_id,expected_revision,clinic_timezone,day_from,day_until,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .bind(
          crypto.randomUUID(),
          clinicId,
          actor.id,
          actor.hash,
          input.requestId,
          intent,
          kind,
          input.policy ?? null,
          input.source ?? null,
          input.appointmentId ?? null,
          input.expectedRevision,
          clinic.timezone,
          range.from,
          range.until,
          stamp,
        )
        .run();
    } catch (error) {
      await recheck(identity, clinicId, actor, true);
      if (await replay()) return settings(identity, clinicId);
      if (/queue_permission_revoked/.test(String(error?.message)))
        throw new ApiFailure("staff_required", 403);
      if (
        /queue_stale_revision|queue_move_unavailable/.test(
          String(error?.message),
        )
      )
        throw new ApiFailure("queue_conflict", 409);
      throw error;
    }
    await recheck(identity, clinicId, actor, true);
    return settings(identity, clinicId);
  }
  return {
    getClinicQueueSettings: settings,
    async updateClinicQueueSettings(identity, clinicId, input) {
      return command(identity, clinicId, input, "settings");
    },
    async moveClinicQueueNext(identity, clinicId, input) {
      await command(identity, clinicId, input, "next");
      return staffQueue.getStaffClinicQueue(identity,clinicId);
    },
  };
}
