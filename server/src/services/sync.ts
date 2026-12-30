import { prisma } from "../db.js";
import { getRecentActivities, downloadAndParse } from "./garmin.js";
import { getUserById } from "./users.js";
import { computeZones } from "../data/program.js";
import { osloDay, osloNoon } from "../lib/dates.js";
import { dayNum, noonUtc } from "../engine/days.js";
import { isRunningSport, rankMatches, type MatchCandidate } from "../engine/match.js";
import { checkGoalsAgainstWorkout, markGoalDoneBySession } from "./goals.js";
import { ensurePlan } from "./planner.js";
import type { ParsedWorkout } from "./fit.js";

export interface SyncResult {
  imported: number;
  skipped: number;
  matched: number;
  errors: string[];
}

// Én synk om gangen per bruker: et dobbeltklikk/overlappende kall gjenbruker
// den pågående synken i stedet for å kappløpe om de samme aktivitetene.
const runningSyncs = new Map<number, Promise<SyncResult>>();

/** Henter nye aktiviteter fra Garmin for en bruker, lagrer og kobler til planlagte økter. */
export function syncGarmin(userId: number, limit = 20): Promise<SyncResult> {
  const existing = runningSyncs.get(userId);
  if (existing) return existing;
  const p = doSync(userId, limit).finally(() => runningSyncs.delete(userId));
  runningSyncs.set(userId, p);
  return p;
}

async function doSync(userId: number, limit: number): Promise<SyncResult> {
  const result: SyncResult = { imported: 0, skipped: 0, matched: 0, errors: [] };
  const user = await getUserById(userId);
  if (!user) throw new Error("Bruker finnes ikke");

  const activities = await getRecentActivities(user, limit);

  // Aktiviteter brukeren har slettet/ignorert – skal ikke importeres på nytt
  const ignored = new Set(
    (await prisma.ignoredActivity.findMany({ where: { userId }, select: { garminActivityId: true } })).map(
      (i) => i.garminActivityId
    )
  );

  for (const act of activities) {
    const garminActivityId = String(act.activityId);
    if (ignored.has(garminActivityId)) {
      result.skipped++;
      continue;
    }
    const existing = await prisma.workout.findFirst({ where: { userId, garminActivityId } });
    if (existing) {
      result.skipped++;
      continue;
    }
    const typeKey = act.activityType?.typeKey ?? "";
    try {
      // Brukerens egne pulssoner styrer tid-i-sone-fordelingen som lagres.
      const parsed = await downloadAndParse(user, act, computeZones(user.maxHr, user.restHr));
      const workout = await storeWorkout(userId, garminActivityId, act, parsed, typeKey);
      result.imported++;
      const matched = await matchToPlanned(userId, workout.id, parsed.startTime, parsed.distanceKm ?? null, {
        sport: workout.sport,
        rawType: workout.rawType,
      });
      if (matched) result.matched++;
      // Mål uten dato (distanse/tid) nås når en tur viser det
      await checkGoalsAgainstWorkout(userId, workout);
    } catch (e) {
      result.errors.push(`${garminActivityId}: ${(e as Error).message}`);
    }
  }

  await prisma.user.update({ where: { id: userId }, data: { lastGarminSync: new Date() } });

  // Hold planen fire uker fram (og la den gå videre når et mål er passert).
  // En feil her skal ikke velte selve synken.
  try {
    await ensurePlan(userId);
  } catch (e) {
    console.error(`Rullering av plan etter synk feilet for bruker ${userId}:`, e);
  }
  return result;
}

async function storeWorkout(
  userId: number,
  garminActivityId: string,
  act: { activityName?: string },
  p: ParsedWorkout,
  typeKey: string
) {
  return prisma.workout.create({
    data: {
      userId,
      garminActivityId,
      startTime: p.startTime,
      sport: p.sport ?? typeKey,
      name: act.activityName ?? null,
      distanceKm: p.distanceKm ?? null,
      durationSec: p.durationSec ?? null,
      avgHr: p.avgHr ?? null,
      maxHr: p.maxHr ?? null,
      avgPaceSecPerKm: p.avgPaceSecPerKm ?? null,
      elevationGainM: p.elevationGainM ?? null,
      avgCadence: p.avgCadence ?? null,
      calories: p.calories ?? null,
      hrZoneSecondsJson: JSON.stringify(p.hrZoneSeconds),
      streamsJson: JSON.stringify(downsample(p.streams)),
      lapsJson: JSON.stringify(p.laps),
      rawType: typeKey,
    },
  });
}

function downsample<T>(arr: T[], target = 600): T[] {
  if (arr.length <= target) return arr;
  const step = Math.ceil(arr.length / target);
  return arr.filter((_, i) => i % step === 0);
}

/**
 * Koble en økt til en ukoblet planlagt økt (samme bruker).
 *  - Bare løpeturer kobles – en sykkeltur skal ikke «fullføre» en løpeøkt.
 *  - Vanlige økter: innen ±2 dager; samme dag først, så best distanse.
 *  - Løpsdagen (og delmål): kobles automatisk når turen er løpt på selve dagen
 *    og er minst 80 % av distansen. Da markeres også målet som nådd.
 * Reglene ligger i engine/match.ts. Brukeren kan uansett overstyre manuelt etterpå.
 */
export async function matchToPlanned(
  userId: number,
  workoutId: number,
  when: Date,
  distanceKm: number | null = null,
  kind: { sport?: string | null; rawType?: string | null } = {}
): Promise<boolean> {
  if (!isRunningSport(kind.sport, kind.rawType)) return false;

  const workoutDayN = dayNum(osloDay(when));
  // Bare økter som fortsatt venter: en økt brukeren har hoppet over eller
  // manuelt fullført skal IKKE stjeles av auto-matchingen.
  const rows = await prisma.plannedSession.findMany({
    where: {
      userId,
      workoutId: null,
      status: { in: ["planned", "moved"] },
      date: { gte: noonUtc(workoutDayN - 3), lte: noonUtc(workoutDayN + 3) },
    },
    include: { goal: { select: { kind: true } } },
  });
  const candidates: MatchCandidate[] = rows.map((r) => ({
    id: r.id,
    dayN: dayNum(r.date.toISOString()),
    type: r.type,
    plannedDistanceKm: r.plannedDistanceKm,
    fixedDate: r.type === "race" || (r.type === "test" && r.goal?.kind === "date"),
  }));
  const ranked = rankMatches(candidates, workoutDayN, distanceKm);
  if (ranked.length === 0) return false;

  // Fullført-datoen settes til datoen økten FAKTISK ble gjennomført (ikke planlagt dag).
  // Normaliser til kl 12 UTC på den NORSKE kalenderdagen (appens datokonvensjon).
  const doneDate = osloNoon(when);

  // Atomisk kobling: to samtidige økter kan ellers velge samme kandidat, der
  // den siste stille overskriver den førstes kobling.
  for (const candidate of ranked) {
    const linked = await prisma.plannedSession.updateMany({
      where: { id: candidate.id, workoutId: null },
      data: { workoutId, status: "completed", date: doneDate },
    });
    if (linked.count > 0) {
      if (candidate.fixedDate) await markGoalDoneBySession(candidate.id, when);
      return true;
    }
  }
  return false;
}
