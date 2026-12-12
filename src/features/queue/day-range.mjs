import { Temporal } from "@js-temporal/polyfill";
import { clinicDay } from "../reception/clinic-day.mjs";
export function clinicDayRange(stamp, zone) {
  const day = clinicDay(stamp, zone),
    date = Temporal.PlainDate.from(day),
    start = date.toZonedDateTime(zone);
  if (start.toPlainDate().toString() !== day)
    throw new RangeError("invalid_clinic_day");
  const from = start.epochMilliseconds,
    until = date.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
  if (
    !Number.isSafeInteger(from) ||
    from < 1 ||
    !Number.isSafeInteger(until) ||
    until <= from ||
    until - from > 7 * 86400000
  )
    throw new RangeError("invalid_clinic_day");
  return { day, from, until };
}
