import test from "node:test";
import assert from "node:assert/strict";
import {
  clinicDay,
  isAppointmentDay,
} from "../src/features/reception/clinic-day.mjs";
test("arrival day follows the booked clinic calendar rather than server UTC", () => {
  assert.equal(
    clinicDay(Date.parse("2026-12-12T23:30:00Z"), "Africa/Cairo"),
    "2026-12-13",
  );
  assert.equal(
    isAppointmentDay(
      Date.parse("2026-12-12T23:30:00Z"),
      Date.parse("2026-12-13T08:00:00Z"),
      "Africa/Cairo",
    ),
    true,
  );
  assert.equal(
    isAppointmentDay(
      Date.parse("2026-12-12T20:00:00Z"),
      Date.parse("2026-12-13T08:00:00Z"),
      "Africa/Cairo",
    ),
    false,
  );
  assert.equal(
    clinicDay(Date.parse("2026-12-13T02:00:00Z"), "America/Los_Angeles"),
    "2026-12-12",
  );
});
test("DST skipped and repeated hours still map to the actual clinic calendar day", () => {
  assert.equal(
    isAppointmentDay(
      Date.parse("2026-03-08T06:59:59Z"),
      Date.parse("2026-03-08T07:00:00Z"),
      "America/New_York",
    ),
    true,
  );
  assert.equal(
    isAppointmentDay(
      Date.parse("2026-11-01T05:30:00Z"),
      Date.parse("2026-11-01T06:30:00Z"),
      "America/New_York",
    ),
    true,
  );
  assert.equal(
    isAppointmentDay(
      Date.parse("2026-11-01T03:59:59Z"),
      Date.parse("2026-11-01T06:30:00Z"),
      "America/New_York",
    ),
    false,
  );
});
test("invalid or unsafe clinic day input fails closed", () => {
  for (const stamp of [0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => clinicDay(stamp, "Africa/Cairo"), RangeError);
  for (const zone of ["", null, "Not/A_Timezone", "x".repeat(65)])
    assert.throws(() => clinicDay(1800000000000, zone), RangeError);
});
