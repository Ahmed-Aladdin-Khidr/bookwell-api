import validateStaff from "@aladdin/bookwell-contract/validators/staff-appointment";
import { ApiFailure } from "../../errors.mjs";
import {
  appointmentColumns,
  projectPatientAppointment,
} from "../appointments/appointment-projection.mjs";
export const staffColumns =
  appointmentColumns +
  ",a.queue_rank AS queue_rank,s.practitioner_id AS assigned_practitioner_id,COALESCE(a.patient_contact_name,patient.name) AS patient_name,patient.email AS patient_email,COALESCE(a.patient_contact_phone,patient.phone) AS patient_phone";
export const staffJoin =
  "FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN accounts patient ON patient.id=a.patient_id";
export function projectStaffAppointment(row, actor) {
  const result = {
    appointment: projectPatientAppointment(row),
    canManageConsultation:
      row.practitionerAvailable === 1 &&
      actor?.id === row.assigned_practitioner_id &&
      ["practitioner", "dentist"].includes(actor?.role),
    patient: {
      name: row.patient_name,
      email: row.patient_email,
      phone: row.patient_phone,
    },
  };
  if(row.queue_rank!=null)result.queueRank=row.queue_rank;
  if (!validateStaff(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
