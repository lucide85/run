import test from "node:test";
import assert from "node:assert/strict";
import { parseGoalInput } from "../services/goals.js";

// Validering av mål fra klienten: alle fire typene, og feilene brukeren kan få.
const today = "2026-12-30";
const fails = (body: unknown, re: RegExp) =>
  assert.throws(() => parseGoalInput(body, today), (e: Error) => e.name === "ValidationError" && re.test(e.message));

test("datomål: trenger dato i dag eller senere og en distanse", () => {
  const g = parseGoalInput({ kind: "date", date: "2027-03-13", distanceKm: 10, targetTimeSec: 3300 }, today);
  assert.equal(g.date?.toISOString().slice(0, 10), "2027-03-13");
  assert.equal(g.distanceKm, 10);
  assert.equal(g.targetTimeSec, 3300);
  assert.equal(g.priority, "main");
  assert.ok(g.title.length > 0);
  fails({ kind: "date", date: "2026-12-29", distanceKm: 10 }, /i dag eller senere/);
  fails({ kind: "date", date: "2027-03-13" }, /distanse/);
  fails({ kind: "date", date: "2027-02-30", distanceKm: 10 }, /ugyldig dato/);
});

test("tidsmål: trenger distanse og måltid, og får et navn som sier målet", () => {
  assert.equal(parseGoalInput({ kind: "time", distanceKm: 5, targetTimeSec: 1500 }, today).title, "5 km under 25:00");
  assert.equal(parseGoalInput({ kind: "time", distanceKm: 21.1, targetTimeSec: 6300 }, today).title, "21,1 km under 1:45:00");
  assert.equal(parseGoalInput({ kind: "time", distanceKm: 5, targetTimeSec: 1500, title: "Under 25" }, today).title, "Under 25");
  fails({ kind: "time", distanceKm: 5 }, /distanse og måltid/);
  fails({ kind: "time", distanceKm: 5, targetTimeSec: 20 }, /Måltiden/);
});

test("distansemål: trenger en distanse innenfor rimelige grenser", () => {
  assert.equal(parseGoalInput({ kind: "distance", distanceKm: "12,5" }, today).distanceKm, 12.5);
  fails({ kind: "distance" }, /distanse/);
  fails({ kind: "distance", distanceKm: 400 }, /mellom 0 og 250/);
});

test("vanemål: 1–14 turer i uka, sluttdato er valgfri", () => {
  const g = parseGoalInput({ kind: "habit", runsPerWeek: 3 }, today);
  assert.equal(g.runsPerWeek, 3);
  assert.equal(g.endDate, null);
  assert.equal(g.date, null);
  assert.equal(parseGoalInput({ kind: "habit", runsPerWeek: 3, endDate: "2027-06-30" }, today).endDate?.toISOString().slice(0, 10), "2027-06-30");
  fails({ kind: "habit", runsPerWeek: 0 }, /1–14/);
  fails({ kind: "habit", runsPerWeek: 3, endDate: "2026-01-01" }, /i dag eller senere/);
});

test("ukjent type avvises, og det stående målet kan ikke lages herfra", () => {
  fails({ kind: "default", title: "x" }, /hva slags mål/);
  fails({}, /hva slags mål/);
});
