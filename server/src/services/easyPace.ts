import type { User } from "@prisma/client";
import { prisma } from "../db.js";
import { osloDay } from "../lib/dates.js";
import { dayNum, noonUtc } from "../engine/days.js";
import { isRunningSport } from "../engine/match.js";
import { easyPaceOfRun, easyPaceTrend, easyZone, testDistanceKm, TREND_DAYS, type StreamSample } from "../engine/easyPace.js";
import { classifyLaps, parseLapsJson, workSummary } from "./intervals.js";
import { historyCutoff } from "./history.js";
import { bestSegmentSec } from "./records.js";

/**
 * «Blir jeg bedre?» – poengtavla for det stående målet.
 *
 * Tempo ved rolig puls for hver rolige tur det siste året, trenden (median av
 * de sju siste), og testene som er løpt. Alt regnes fra lagrede turer hver
 * gang – ingenting lagres. Reglene for selve målingen ligger i engine/easyPace.ts.
 */

export interface EasyPacePoint {
  date: string; // YYYY-MM-DD (norsk kalenderdag)
  workoutId: number;
  name: string | null;
  distanceKm: number | null;
  /** Tempo ved referansepulsen for denne turen (sek/km). */
  paceSec: number;
  /** Median av de siste turene fram til og med denne – null til det er nok turer. */
  trendSec: number | null;
  /** Minutter av turen som lå i rolig sone og ble målt. */
  zoneMin: number;
}

export interface TestResult {
  date: string;
  distanceKm: number | null;
  sec: number | null;
  workoutId: number | null;
}

export interface EasyPaceResult {
  refHr: number;
  zoneMin: number;
  zoneMax: number;
  points: EasyPacePoint[];
  tests: TestResult[];
}

/** Så langt tilbake figuren kan vise. */
const WINDOW_DAYS = 366;

function parseStreams(json: string | null | undefined): StreamSample[] {
  try {
    const v = json ? JSON.parse(json) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Testene som er løpt (eldst først). Delmål – løp brukt som en hard økt – er ikke tester. */
export async function completedTests(userId: number, since?: Date): Promise<TestResult[]> {
  const sessions = await prisma.plannedSession.findMany({
    where: { userId, type: "test", status: "completed", ...(since ? { date: { gte: since } } : {}) },
    orderBy: { date: "asc" },
    include: {
      goal: { select: { kind: true } },
      workout: { select: { id: true, startTime: true, distanceKm: true, durationSec: true, streamsJson: true } },
    },
  });
  return sessions
    .filter((s) => s.goal?.kind !== "date")
    .map((s) => {
      const km = testDistanceKm(s.title, s.plannedDistanceKm);
      let sec: number | null = null;
      if (s.workout && km) {
        sec = bestSegmentSec(parseStreams(s.workout.streamsJson) as { t?: number; distanceKm?: number }[], km);
        // Uten strøm: bruk hele turen hvis den er omtrent så lang som testen
        if (sec == null && s.workout.durationSec && s.workout.distanceKm && Math.abs(s.workout.distanceKm - km) <= 0.3) {
          sec = Math.round(s.workout.durationSec);
        }
      }
      return { date: osloDay(s.workout?.startTime ?? s.date), distanceKm: km, sec, workoutId: s.workout?.id ?? null };
    });
}

export async function easyPaceSeries(user: User, today: string = osloDay(new Date())): Promise<EasyPaceResult> {
  const zone = easyZone(user.maxHr, user.restHr);
  const todayN = dayNum(today);
  // Litt lenger tilbake enn vinduet, så trenden har turer å bygge på fra første punkt
  let from = new Date(noonUtc(todayN - WINDOW_DAYS - TREND_DAYS).getTime() - 12 * 3_600_000);
  const cutoff = await historyCutoff(user);
  if (cutoff && cutoff > from) from = cutoff;

  const workouts = await prisma.workout.findMany({
    where: { userId: user.id, startTime: { gte: from }, streamsJson: { not: null } },
    orderBy: { startTime: "asc" },
    select: {
      id: true,
      startTime: true,
      sport: true,
      rawType: true,
      name: true,
      distanceKm: true,
      streamsJson: true,
      lapsJson: true,
      plannedSession: { select: { type: true } },
    },
  });

  const measured: (Omit<EasyPacePoint, "trendSec"> & { day: number })[] = [];
  for (const w of workouts) {
    if (!isRunningSport(w.sport, w.rawType)) continue;
    // Bare rolige turer: intervaller, tester og løp sier noe annet enn rolig fart.
    const planned = w.plannedSession?.type;
    if (planned === "quality" || planned === "test" || planned === "race") continue;
    // Turer utenfor planen: hopp over dem som har et tydelig intervallmønster.
    if (!planned && workSummary(classifyLaps(parseLapsJson(w.lapsJson)))) continue;
    const r = easyPaceOfRun(parseStreams(w.streamsJson), zone);
    if (!r) continue;
    const date = osloDay(w.startTime);
    measured.push({
      date,
      day: dayNum(date),
      workoutId: w.id,
      name: w.name,
      distanceKm: w.distanceKm,
      paceSec: r.paceSec,
      zoneMin: Math.round(r.zoneSec / 60),
    });
  }

  const trend = easyPaceTrend(measured);
  const points = measured
    .map(({ day, ...p }, i) => ({ ...p, trendSec: trend[i], day }))
    .filter((p) => p.day >= todayN - WINDOW_DAYS)
    .map(({ day: _day, ...p }) => p);

  return { refHr: zone.ref, zoneMin: zone.min, zoneMax: zone.max, points, tests: await completedTests(user.id, from) };
}
