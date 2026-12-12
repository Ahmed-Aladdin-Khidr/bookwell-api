import validateStaff from "@aladdin/bookwell-contract/validators/staff-appointment";
import { ApiFailure } from "../../errors.mjs";
import {
  appointmentColumns,
  projectPatientAppointment,
} from "../appointments/appointment-projection.mjs";
export const staffColumns =
  appointmentColumns +
  ",s.practitioner_id AS assigned_practitioner_id,patient.name AS patient_name,patient.email AS patient_email,patient.phone AS patient_phone";
export const staffJoin =
  "FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN accounts patient ON patient.id=a.patient_id";
export function projectStaffAppointment(row, actor) {
  const result = {
    appointment: projectPatientAppointment(row),
    canManageConsultation:
      row.kind === "clinic" &&
      row.practitionerAvailable === 1 &&
      actor?.id === row.assigned_practitioner_id &&
      ["practitioner", "dentist"].includes(actor?.role),
    patient: {
      name: row.patient_name,
      email: row.patient_email,
      phone: row.patient_phone,
    },
  };
  if (!validateStaff(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
