import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_NIGHT_READING,
  normalizeNightReading,
  nightReadingActive,
  nightReadingFilter,
} from "../src/lib/manga/night-reading.ts";

const at = (hour: number, minute = 0) => new Date(2026, 11, 12, hour, minute);
test("night reading is off by default and sanitizes stored preferences", () => {
  assert.deepEqual(normalizeNightReading(null), DEFAULT_NIGHT_READING);
  assert.deepEqual(
    normalizeNightReading({
      mode: "invalid",
      brightness: -10,
      warmth: 200,
      inverted: "yes",
      start: "24:01",
      end: "09:99",
    }),
    {
      ...DEFAULT_NIGHT_READING,
      brightness: 20,
      warmth: 100,
    },
  );
  assert.equal(normalizeNightReading({ brightness: NaN }).brightness, 65);
  assert.equal(normalizeNightReading({ brightness: 101 }).brightness, 100);
});
test("night reading handles manual, daytime and overnight schedules", () => {
  const p = normalizeNightReading({ mode: "scheduled" });
  for (const [hour, minute, active] of [
    [20, 59, false],
    [21, 0, true],
    [23, 59, true],
    [0, 0, true],
    [6, 59, true],
    [7, 0, false],
  ] as const)
    assert.equal(nightReadingActive(p, at(hour, minute)), active);
  const day = { ...p, start: "09:00", end: "17:00" };
  assert.equal(nightReadingActive(day, at(9)), true);
  assert.equal(nightReadingActive(day, at(17)), false);
  assert.equal(nightReadingActive({ ...day, end: day.start }, at(9)), false);
  assert.equal(nightReadingActive({ ...p, mode: "off" }, at(23)), false);
  assert.equal(nightReadingActive({ ...p, mode: "on" }, at(12)), true);
});
test("night reading restores original display when off and applies filters in the right order", () => {
  const p = normalizeNightReading({ mode: "on", brightness: 20, warmth: 35, inverted: true });
  assert.equal(nightReadingFilter(p, false), "none");
  assert.equal(nightReadingFilter(p, true), "invert(1) sepia(0.35) brightness(0.2)");
  assert.equal(nightReadingFilter(DEFAULT_NIGHT_READING, true), "brightness(0.65)");
  assert.equal(
    nightReadingFilter({ ...p, inverted: false, warmth: 0, brightness: 100 }, true),
    "none",
  );
});
