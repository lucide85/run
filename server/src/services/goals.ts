import type { Goal, User, Workout } from "@prisma/client";
import { prisma } from "../db.js";
import { osloDay } from "../lib/dates.js";
import { dayNum, isoDay, mondayOf, noonUtc, shortDateNo } from "../engine/days.js";
import { DEFAULT_GOAL_TITLE } from "../engine/plan.js";
import { isRunningSport } from "../engine/match.js";
import type { EngineGoal, GoalKind } from "../engine/types.js";
import { bestSegmentSec } from "./records.js";

/**
 * Mål (v2). Alle brukere har nøyaktig ett stående mål uten dato («Bli en
 * bedre løper»). Andre mål legges til i appen og styrer planen når de
 * nærmer seg. Her bor lagring, validering og flyttingen fra det gamle
 * oppsettet (ett løp lagret som felter på brukeren).
 */

export const GOAL_KINDS: GoalKind[] = ["default", "date", "time", "distance", "habit"];
/** Hovedmål som ligger nærmere hverandre enn dette må brukeren velge mellom. */
export const CLOSE_GOAL_DAYS = 28;

export function toEngineGoal(g: Goal): EngineGoal {
  return {
    id: g.id,
    kind: g.kind as GoalKind,
    title: g.title,
    date: g.date ? g.date.toISOString().slice(0, 10) : null,
    distanceKm: g.distanceKm,
    targetTimeSec: g.targetTimeSec,
    priority: g.priority === "secondary" ? "secondary" : "main",
    status: g.status === "done" ? "done" : g.status === "cancelled" ? "cancelled" : "active",
  };
}

function parseDistanceFromText(text: string | null | undefined): number | null {
  const m = (text ?? "").match(/(\d+(?:[.,]\d+)?)\s*km/i);
  if (m) return Number(m[1].replace(",", "."));
  if (/halvmaraton/i.test(text ?? "")) return 21.1;
  if (/maraton/i.test(text ?? "")) return 42.2;
  return null;
}

/**
 * Sørg for at brukeren har målene sine. Idempotent – trygg å kjøre ved hver
 * oppstart og hver synk. SLETTER ALDRI NOE:
 *  1. Oppretter det stående målet hvis det mangler.
 *  2. Første gang: kopierer det gamle løpsmålet (raceName/raceDate på
 *     brukeren) til et datomål – ferdig hvis datoen er passert – og lar de
 *     eksisterende planlagte øktene peke på det. Feltene på brukeren blir stående.
 *  3. Markerer datomål som ferdige når dagen er passert, så planen går videre.
 */
export async function ensureUserGoals(user: User, today: string = osloDay(new Date())): Promise<void> {
  const todayN = dayNum(today);

  const hasDefault = await prisma.goal.findFirst({ where: { userId: user.id, kind: "default" } });
  if (!hasDefault) {
    await prisma.goal.create({ data: { userId: user.id, kind: "default", title: DEFAULT_GOAL_TITLE, priority: "main", status: "active" } });
  }

  if (!user.goalsMigratedAt) {
    await prisma.$transaction(async (tx) => {
      // Programuke 1: regnes tilbake fra en økt som fortsatt står på planlagt dag
      // (fullførte økter er flyttet til dagen de faktisk ble løpt).
      const sessions = await tx.plannedSession.findMany({
        where: { userId: user.id },
        select: { date: true, week: true, status: true, type: true, plannedDistanceKm: true },
        orderBy: { date: "asc" },
      });
      const anchor = sessions.find((s) => s.status === "planned" && s.type !== "race") ?? sessions.find((s) => s.type !== "race") ?? null;
      const planEpoch = anchor ? noonUtc(mondayOf(dayNum(anchor.date.toISOString())) - (anchor.week - 1) * 7) : null;

      if (user.raceDate) {
        const raceN = dayNum(user.raceDate.toISOString());
        let distanceKm: number | null = null;
        try {
          const answers = user.onboardingAnswersJson ? JSON.parse(user.onboardingAnswersJson) : null;
          if (answers && Number(answers.raceDistanceKm) > 0) distanceKm = Number(answers.raceDistanceKm);
        } catch {
          distanceKm = null;
        }
        distanceKm ??= sessions.find((s) => s.type === "race")?.plannedDistanceKm ?? parseDistanceFromText(user.raceName);
        const passed = raceN < todayN;
        const goal = await tx.goal.create({
          data: {
            userId: user.id,
            kind: "date",
            title: user.raceName?.trim() || "Løp",
            date: noonUtc(raceN),
            distanceKm,
            priority: "main",
            status: passed ? "done" : "active",
            completedAt: passed ? noonUtc(raceN) : null,
          },
        });
        // De eksisterende øktene ble laget for dette målet. Rå SQL med vilje:
        // bare den nye kolonnen settes, og updatedAt på gamle økter røres ikke.
        await tx.$executeRaw`UPDATE "PlannedSession" SET "goalId" = ${goal.id} WHERE "userId" = ${user.id} AND "goalId" IS NULL`;
      }
      await tx.user.update({
        where: { id: user.id },
        data: { goalsMigratedAt: new Date(), ...(user.planEpoch ? {} : { planEpoch }) },
      });
    });
  }

  // Passerte datomål er ferdige; vanemål med sluttdato likeså.
  await prisma.goal.updateMany({
    where: { userId: user.id, kind: "date", status: "active", date: { lt: noonUtc(todayN) } },
    data: { status: "done" },
  });
  const justDone = await prisma.goal.findMany({ where: { userId: user.id, kind: "date", status: "done", completedAt: null } });
  for (const g of justDone) await prisma.goal.update({ where: { id: g.id }, data: { completedAt: g.date } });
  await prisma.goal.updateMany({
    where: { userId: user.id, kind: "habit", status: "active", endDate: { lt: noonUtc(todayN) } },
    data: { status: "done", completedAt: new Date() },
  });
}

/** Alle mål for en bruker (stående mål først, så etter dato). */
export async function listGoals(userId: number): Promise<Goal[]> {
  const goals = await prisma.goal.findMany({ where: { userId } });
  const rank = (g: Goal) => (g.kind === "default" ? 0 : g.status === "active" ? 1 : g.status === "done" ? 2 : 3);
  return goals.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    const da = a.date?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const db = b.date?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return da !== db ? da - db : a.id - b.id;
  });
}

export interface GoalInput {
  kind: "date" | "time" | "distance" | "habit";
  title: string;
  date: Date | null;
  distanceKm: number | null;
  targetTimeSec: number | null;
  runsPerWeek: number | null;
  endDate: Date | null;
  priority: "main" | "secondary";
}

const fail = (msg: string): never => {
  const e = new Error(msg);
  e.name = "ValidationError";
  throw e;
};

function parseDay(v: unknown, label: string): number {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(v)) return fail(`${label}: ugyldig dato.`);
  const n = dayNum(v);
  if (!Number.isFinite(n) || isoDay(n) !== v.slice(0, 10)) return fail(`${label}: ugyldig dato.`);
  return n;
}

/** Valider et mål fra klienten. Kaster ValidationError med en melding brukeren kan lese. */
export function parseGoalInput(body: unknown, today: string): GoalInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const kind = b.kind;
  if (kind !== "date" && kind !== "time" && kind !== "distance" && kind !== "habit") {
    return fail("Velg hva slags mål det er: dato, tid, distanse eller vane.");
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(",", "."))) ? Number(v.replace(",", ".")) : null);
  const distanceKm = num(b.distanceKm);
  const targetTimeSec = num(b.targetTimeSec);
  const runsPerWeek = num(b.runsPerWeek);
  if (distanceKm != null && (distanceKm <= 0 || distanceKm > 250)) fail("Distansen må være mellom 0 og 250 km.");
  if (targetTimeSec != null && (targetTimeSec < 60 || targetTimeSec > 48 * 3600)) fail("Måltiden ser ikke riktig ut.");

  const out: GoalInput = {
    kind,
    title: typeof b.title === "string" ? b.title.trim().slice(0, 120) : "",
    date: null,
    distanceKm: null,
    targetTimeSec: null,
    runsPerWeek: null,
    endDate: null,
    priority: b.priority === "secondary" ? "secondary" : "main",
  };
  const todayN = dayNum(today);

  if (kind === "date") {
    const n = parseDay(b.date, "Måldag");
    if (n < todayN) fail("Måldagen må være i dag eller senere.");
    if (distanceKm == null) fail("Et datomål trenger en distanse.");
    out.date = noonUtc(n);
    out.distanceKm = distanceKm;
    out.targetTimeSec = targetTimeSec != null ? Math.round(targetTimeSec) : null;
    out.title ||= `${String(distanceKm).replace(".", ",")} km ${shortDateNo(n)}`;
  } else if (kind === "time") {
    if (distanceKm == null || targetTimeSec == null) fail("Et tidsmål trenger både distanse og måltid.");
    out.distanceKm = distanceKm;
    out.targetTimeSec = Math.round(targetTimeSec!);
    const t = out.targetTimeSec;
    const clock = t >= 3600 ? `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
    out.title ||= `${String(distanceKm).replace(".", ",")} km under ${clock}`;
  } else if (kind === "distance") {
    if (distanceKm == null) fail("Et distansemål trenger en distanse.");
    out.distanceKm = distanceKm;
    out.title ||= `Løpe ${String(distanceKm).replace(".", ",")} km uten stopp`;
  } else {
    if (runsPerWeek == null || runsPerWeek < 1 || runsPerWeek > 14) fail("Et vanemål trenger antall turer i uka (1–14).");
    out.runsPerWeek = Math.round(runsPerWeek!);
    if (b.endDate != null && b.endDate !== "") {
      const n = parseDay(b.endDate, "Sluttdato");
      if (n < todayN) fail("Sluttdatoen må være i dag eller senere.");
      out.endDate = noonUtc(n);
    }
    out.title ||= `${out.runsPerWeek} turer i uka`;
  }
  return out;
}

/** Andre aktive hovedmål med dato som ligger tett på en gitt dag. */
export async function closeMainGoals(userId: number, date: Date, exceptId?: number): Promise<Goal[]> {
  const n = dayNum(date.toISOString());
  const others = await prisma.goal.findMany({
    where: { userId, kind: "date", priority: "main", status: "active", date: { not: null }, ...(exceptId ? { id: { not: exceptId } } : {}) },
  });
  return others.filter((g) => Math.abs(dayNum(g.date!.toISOString()) - n) < CLOSE_GOAL_DAYS);
}

/** Når en planlagt løpsdag/delmål er koblet til en gjennomført tur, er målet nådd. */
export async function markGoalDoneBySession(sessionId: number, when: Date): Promise<void> {
  const s = await prisma.plannedSession.findUnique({ where: { id: sessionId }, include: { goal: true } });
  if (!s?.goal || s.goal.kind !== "date" || s.goal.status !== "active") return;
  if (s.type !== "race" && s.type !== "test") return;
  await prisma.goal.update({ where: { id: s.goal.id }, data: { status: "done", completedAt: when } });
}

/**
 * Mål uten dato nås når en tur viser det: distansemål når turen er lang nok,
 * tidsmål når raskeste sammenhengende segment på distansen er under måltiden.
 * Returnerer målene som ble nådd.
 */
export async function checkGoalsAgainstWorkout(
  userId: number,
  w: Pick<Workout, "id" | "startTime" | "distanceKm" | "sport" | "rawType" | "streamsJson">
): Promise<Goal[]> {
  if (!isRunningSport(w.sport, w.rawType) || !w.distanceKm) return [];
  const open = await prisma.goal.findMany({ where: { userId, status: "active", kind: { in: ["distance", "time"] } } });
  const reached: Goal[] = [];
  for (const g of open) {
    if (!g.distanceKm) continue;
    if (w.startTime < g.createdAt) continue; // bare turer løpt etter at målet ble satt
    let ok = false;
    if (g.kind === "distance") ok = w.distanceKm >= g.distanceKm - 0.02;
    else if (g.targetTimeSec && w.distanceKm >= g.distanceKm) {
      let streams: unknown[] = [];
      try {
        streams = w.streamsJson ? JSON.parse(w.streamsJson) : [];
      } catch {
        streams = [];
      }
      const best = bestSegmentSec(streams as { t?: number; distanceKm?: number }[], g.distanceKm);
      ok = best != null && best <= g.targetTimeSec;
    }
    if (ok) reached.push(await prisma.goal.update({ where: { id: g.id }, data: { status: "done", completedAt: w.startTime } }));
  }
  return reached;
}

/**
 * Én setning til AI-treneren om hva brukeren trener mot NÅ. Erstatter den
 * gamle «trener mot <løp> den <dato>», som fortsatte å peke på et løp som
 * var ferdig.
 */
export async function coachFocus(userId: number, today: string = osloDay(new Date())): Promise<string> {
  const todayN = dayNum(today);
  const goals = await prisma.goal.findMany({ where: { userId, status: "active" } });
  const dated = goals
    .filter((g) => g.kind === "date" && g.priority === "main" && g.date && dayNum(g.date.toISOString()) >= todayN)
    .sort((a, b) => a.date!.getTime() - b.date!.getTime());
  const parts: string[] = [];
  if (dated.length > 0) {
    const g = dated[0];
    const days = dayNum(g.date!.toISOString()) - todayN;
    parts.push(
      `trener mot «${g.title}»${g.distanceKm ? ` (${g.distanceKm} km)` : ""} den ${g.date!.toISOString().slice(0, 10)} – ${days} dager igjen`
    );
    if (dated.length > 1) parts.push(`og har ${dated.length - 1} senere mål på lista`);
  } else {
    parts.push("trener for å bli en bedre løper – det er ingen løpsdato nå, og treningen ruller i fireukersblokker (tre uker som bygger, én lettere)");
  }
  const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  for (const g of goals) {
    if (g.kind === "time" && g.distanceKm && g.targetTimeSec) parts.push(`har som mål å løpe ${g.distanceKm} km under ${fmt(g.targetTimeSec)}`);
    if (g.kind === "distance" && g.distanceKm) parts.push(`har som mål å løpe ${g.distanceKm} km sammenhengende`);
    if (g.kind === "habit" && g.runsPerWeek) parts.push(`vil holde ${g.runsPerWeek} turer i uka`);
  }
  return parts.join(", ");
}

export interface HabitProgress {
  /** Ferdige uker siden målet ble satt, og hvor mange av dem som nådde antallet. */
  weeks: number;
  hit: number;
  thisWeek: number;
  /** De siste ukene (eldst først, inneværende uke sist) – til prikkene på målsiden. */
  perWeek: { monday: string; runs: number; current: boolean }[];
}

/** Vanemål: hvor mange av ukene siden målet ble satt har nok turer? */
export async function habitProgress(goal: Goal, today: string = osloDay(new Date())): Promise<HabitProgress> {
  const todayN = dayNum(today);
  const startMon = mondayOf(dayNum(osloDay(goal.createdAt)));
  const endN = Math.min(todayN, goal.endDate ? dayNum(goal.endDate.toISOString()) : todayN);
  const workouts = await prisma.workout.findMany({
    where: { userId: goal.userId, startTime: { gte: new Date(noonUtc(startMon).getTime() - 14 * 3_600_000) } },
    select: { startTime: true, sport: true, rawType: true },
  });
  const perWeek = new Map<number, number>();
  for (const w of workouts) {
    if (!isRunningSport(w.sport, w.rawType)) continue;
    const n = dayNum(osloDay(w.startTime));
    if (n < startMon || n > endN) continue;
    const m = mondayOf(n);
    perWeek.set(m, (perWeek.get(m) ?? 0) + 1);
  }
  let weeks = 0;
  let hit = 0;
  const curMon = mondayOf(todayN);
  const list: HabitProgress["perWeek"] = [];
  for (let m = startMon; m <= mondayOf(endN); m += 7) {
    list.push({ monday: isoDay(m), runs: perWeek.get(m) ?? 0, current: m === curMon });
    if (m === curMon) continue; // inneværende uke er ikke ferdig
    weeks++;
    if ((perWeek.get(m) ?? 0) >= (goal.runsPerWeek ?? 1)) hit++;
  }
  return { weeks, hit, thisWeek: perWeek.get(curMon) ?? 0, perWeek: list.slice(-12) };
}

export interface BestProgress {
  /** Beste så langt: km for distansemål, sekunder for tidsmål. Null = ingen tur å vise til ennå. */
  best: number | null;
  bestDate: string | null;
  workoutId: number | null;
  /** Hvor langt tilbake vi har lett. */
  windowDays: number;
}

/**
 * Distanse- og tidsmål: hvor nær er du i dag? Ser på løpeturene de siste
 * månedene (også før målet ble satt), så målet har et utgangspunkt fra dag én.
 * Selve målet regnes bare som nådd av en tur løpt etter at det ble satt.
 */
export async function bestProgress(goal: Goal, today: string = osloDay(new Date())): Promise<BestProgress | null> {
  if (!goal.distanceKm || (goal.kind !== "distance" && goal.kind !== "time")) return null;
  const windowDays = goal.kind === "distance" ? 90 : 180;
  const since = new Date(noonUtc(dayNum(today) - windowDays).getTime());
  const from = goal.createdAt < since ? goal.createdAt : since;
  const workouts = await prisma.workout.findMany({
    where: { userId: goal.userId, startTime: { gte: from }, distanceKm: { not: null } },
    select: { id: true, startTime: true, sport: true, rawType: true, distanceKm: true, streamsJson: goal.kind === "time" },
    orderBy: { startTime: "asc" },
  });
  let best: number | null = null;
  let bestDate: string | null = null;
  let workoutId: number | null = null;
  for (const w of workouts) {
    if (!isRunningSport(w.sport, w.rawType) || !w.distanceKm) continue;
    let value: number | null = null;
    if (goal.kind === "distance") value = w.distanceKm;
    else if (w.distanceKm >= goal.distanceKm - 0.02) {
      let streams: unknown[] = [];
      try {
        const raw = (w as { streamsJson?: string | null }).streamsJson;
        streams = raw ? JSON.parse(raw) : [];
      } catch {
        streams = [];
      }
      value = bestSegmentSec(streams as { t?: number; distanceKm?: number }[], goal.distanceKm);
    }
    if (value == null) continue;
    const better = best == null || (goal.kind === "distance" ? value > best : value < best);
    if (better) {
      best = value;
      bestDate = osloDay(w.startTime);
      workoutId = w.id;
    }
  }
  return { best, bestDate, workoutId, windowDays };
}

/** Det stående målet: siste 5 km-test som er løpt, så framgangen har et tall. */
export async function lastTest(userId: number): Promise<{ date: string; distanceKm: number | null; sec: number | null; workoutId: number | null } | null> {
  const s = await prisma.plannedSession.findFirst({
    where: { userId, type: "test", status: "completed" },
    orderBy: { date: "desc" },
    include: { workout: { select: { id: true, startTime: true, distanceKm: true, durationSec: true, streamsJson: true } } },
  });
  if (!s) return null;
  const km = s.plannedDistanceKm ?? null;
  let sec: number | null = null;
  if (s.workout && km) {
    try {
      const streams = s.workout.streamsJson ? JSON.parse(s.workout.streamsJson) : [];
      sec = bestSegmentSec(streams, km);
    } catch {
      sec = null;
    }
    // Uten strøm: bruk hele turen hvis den er omtrent så lang som testen
    if (sec == null && s.workout.durationSec && s.workout.distanceKm && Math.abs(s.workout.distanceKm - km) <= 0.3) sec = Math.round(s.workout.durationSec);
  }
  return { date: osloDay(s.workout?.startTime ?? s.date), distanceKm: km, sec, workoutId: s.workout?.id ?? null };
}

/** Løpte kilometer per uke de siste ukene (eldst først, uten inneværende uke). */
export async function pastWeeks(userId: number, count = 6, today: string = osloDay(new Date())): Promise<{ monday: string; km: number; runs: number }[]> {
  const curMon = mondayOf(dayNum(today));
  const startMon = curMon - count * 7;
  const workouts = await prisma.workout.findMany({
    where: { userId, startTime: { gte: new Date(noonUtc(startMon).getTime() - 14 * 3_600_000) } },
    select: { startTime: true, sport: true, rawType: true, distanceKm: true },
  });
  const out = Array.from({ length: count }, (_, i) => ({ monday: isoDay(startMon + i * 7), km: 0, runs: 0 }));
  for (const w of workouts) {
    if (!isRunningSport(w.sport, w.rawType)) continue;
    const m = mondayOf(dayNum(osloDay(w.startTime)));
    const i = (m - startMon) / 7;
    if (i < 0 || i >= count) continue;
    out[i].km += w.distanceKm ?? 0;
    out[i].runs++;
  }
  return out.map((w) => ({ ...w, km: Math.round(w.km * 10) / 10 }));
}
