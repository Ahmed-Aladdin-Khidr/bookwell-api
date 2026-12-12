// Calendar-day comparison must use the booked clinic timezone, never the server's UTC date.
export function clinicDay(stamp, timeZone) {
  if (
    !Number.isSafeInteger(stamp) ||
    stamp < 1 ||
    typeof timeZone !== "string" ||
    !timeZone ||
    timeZone.length > 64
  )
    throw new RangeError("invalid_clinic_day");
  const parts = new Intl.DateTimeFormat("en", {
    calendar: "iso8601",
    numberingSystem: "latn",
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(stamp);
  const part = (type) => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function isAppointmentDay(now, startsAt, timeZone) {
  return clinicDay(now, timeZone) === clinicDay(startsAt, timeZone);
}
