import validateAppointment from "@aladdin/bookwell-contract/validators/patient-appointment";
import { ApiFailure } from "../../errors.mjs";
export const activePractitioner =
  "EXISTS (SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=s.clinic_id AND m.account_id=s.practitioner_id AND m.role IN ('practitioner','dentist')) AND NOT EXISTS (SELECT 1 FROM deleted_identities d WHERE d.identity_hash=s.practitioner_identity_hash)";
export const appointmentColumns = `a.id,a.slot_id AS slotId,a.clinic_snapshot,a.practitioner_snapshot,a.starts_at AS startsAt,a.ends_at AS endsAt,a.kind,a.status,a.booking_confirmed_at AS bookingConfirmedAt,a.cancellation_reason AS cancellationReason,a.cancelled_at AS cancelledAt,a.phone_follow_up_required AS phoneFollowUpRequired,a.arrival_requested_at AS arrivalRequestedAt,a.checked_in_at AS checkedInAt,CASE WHEN ${activePractitioner} THEN 1 ELSE 0 END AS practitionerAvailable`;
export function projectPatientAppointment(row) {
  try {
    const result = {
      id: row.id,
      slotId: row.slotId,
      clinic: JSON.parse(row.clinic_snapshot),
      practitioner: JSON.parse(row.practitioner_snapshot),
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      kind: row.kind,
      status: row.status,
      arrivalRequestedAt: row.arrivalRequestedAt ?? null,
      checkedInAt: row.checkedInAt ?? null,
      practitionerAvailable: row.practitionerAvailable === 1,
    };
    if (row.bookingConfirmedAt != null) result.bookingConfirmedAt = row.bookingConfirmedAt;
    if (row.cancellationReason) result.cancellation = {
      reason: row.cancellationReason, at: row.cancelledAt,
      phoneFollowUpRequired: row.phoneFollowUpRequired === 1,
    };
    if (!validateAppointment(result)) throw Error();
    return result;
  } catch {
    throw new ApiFailure("temporarily_unavailable", 503);
  }
}
