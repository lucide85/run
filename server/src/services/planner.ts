import type { Prisma, User } from "@prisma/client";
import { prisma } from "../db.js";
import { computeZones } from "../data/program.js";
import { osloDay } from "../lib/dates.js";
import { dayNum, dayOffsets, isoDay, mondayOf, noonUtc, shortDateNo } from "../engine/days.js";
import { generatePlan, DETAIL_WEEKS, fmtKm } from "../engine/plan.js";
import { isRunningSport } from "../engine/match.js";
import { ceilingKm, longestIn, restartFloor, toDayRuns, WINDOW_DAYS } from "../engine/limits.js";
import type { EngineGoal, EngineInput, EnginePlan, EngineRun, EngineSession, EngineWeek } from "../engine/types.js";
import { ensureUserGoals, toEngineGoal } from "./goals.js";
import { computeFitness } from "./fitness.js";

/**
 * Limet mellom planmotoren (ren logikk) og databasen:
 *  - bygger motorens inndata fra mål, turer og innstillinger,
 *  - holder fire uker med økter lagret til enhver tid (rullering),
 *  - bytter ut den kommende planen når et mål endres (etter et ja),
 *  - og viser hva som VIL endre seg før noe lagres.
 *
 * Fullførte økter røres aldri: bare kommende, ikke-fullførte økter byttes.
 */

const HARD_TYPES = new Set(["quality", "test", "race"]);
const MAX_HORIZON_WEEKS = 110;

function trainingDays(user: User): string[] {
  try {
    const d = user.trainingDaysJson ? (JSON.parse(user.trainingDaysJson) as unknown) : null;
    if (Array.isArray(d) && d.length > 0) return d.map(String);
  } catch {
    /* faller til standard */
  }
  return ["Tue", "Thu", "Sun"];
}

/** Det brukeren oppga ved oppstart: typisk distanse og tempo. */
function declaredBaseline(user: User): { km: number; paceSec: number | null } | null {
  try {
    const a = user.onboardingAnswersJson ? (JSON.parse(user.onboardingAnswersJson) as Record<string, unknown>) : null;
    const km = Number(a?.typicalDistanceKm);
    if (!(km > 0)) return null;
    const m = typeof a?.typicalPace === "string" ? a.typicalPace.match(/^(\d{1,2})[:.,](\d{2})$/) : null;
    const paceSec = m ? Number(m[1]) * 60 + Number(m[2]) : null;
    return { km: Math.min(km, 21), paceSec: paceSec && paceSec >= 180 && paceSec <= 720 ? paceSec : null };
  } catch {
    return null;
  }
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Horisont i uker: dekker alle datomål (pluss restitusjon), minst 12 uker. */
function horizonWeeks(goals: EngineGoal[], fromN: number): number {
  const mon = mondayOf(fromN);
  let weeks = 12;
  for (const g of goals) {
    if (g.kind !== "date" || !g.date || g.status === "cancelled") continue;
    const n = dayNum(g.date);
    if (n < fromN) continue;
    weeks = Math.max(weeks, Math.ceil((n - mon + 1) / 7) + 4);
  }
  return Math.min(MAX_HORIZON_WEEKS, weeks);
}

export interface EngineContext {
  input: EngineInput;
  todayN: number;
  /** Første dag det kan legges økter på (i morgen hvis det allerede er løpt i dag). */
  startN: number;
}

/**
 * Bygg motorens inndata for en bruker.
 *  - `goals`: overstyr målene (forhåndsvisning av en endring som ikke er lagret).
 *  - `startN` + `assumeStored`: rullering – lagrede kommende økter regnes som gitt.
 */
export async function engineContext(
  user: User,
  opts: { today?: string; goals?: EngineGoal[]; startN?: number; assumeStored?: boolean; weeks?: number } = {}
): Promise<EngineContext> {
  const today = opts.today ?? osloDay(new Date());
  const todayN = dayNum(today);
  const zones = computeZones(user.maxHr, user.restHr);
  const goals = opts.goals ?? (await prisma.goal.findMany({ where: { userId: user.id } })).map(toEngineGoal);

  // Løpte turer siste 120 dager – utgangspunktet er det brukeren faktisk har gjort.
  const since = new Date(noonUtc(todayN - 120).getTime());
  const workouts = await prisma.workout.findMany({
    where: { userId: user.id, startTime: { gte: since } },
    select: {
      startTime: true,
      distanceKm: true,
      sport: true,
      rawType: true,
      avgHr: true,
      avgPaceSecPerKm: true,
      plannedSession: { select: { type: true, lightWeek: true } },
    },
    orderBy: { startTime: "asc" },
  });
  const zone3Min = zones[2]?.min ?? 999;
  const zone2Max = zones[1]?.max ?? 999;
  const runs = workouts.filter((w) => isRunningSport(w.sport, w.rawType) && (w.distanceKm ?? 0) > 0);
  const history: EngineRun[] = runs.map((w) => {
    const t = w.plannedSession?.type;
    const hard = (t ? HARD_TYPES.has(t) || (t === "long" && !w.plannedSession?.lightWeek) : false) || (w.avgHr != null && w.avgHr >= zone3Min);
    return { date: osloDay(w.startTime), distanceKm: w.distanceKm!, hard };
  });
  // Økter krysset av som fullført uten Garmin-tur teller med planlagt distanse.
  const manual = await prisma.plannedSession.findMany({
    where: { userId: user.id, status: "completed", workoutId: null, date: { gte: since } },
    select: { date: true, type: true, plannedDistanceKm: true, lightWeek: true },
  });
  for (const s of manual) {
    if (!s.plannedDistanceKm) continue;
    history.push({
      date: s.date.toISOString().slice(0, 10),
      distanceKm: s.plannedDistanceKm,
      hard: HARD_TYPES.has(s.type) || (s.type === "long" && !s.lightWeek),
    });
  }
  // Ny bruker uten turer: det hun/han oppga som typisk tur er utgangspunktet.
  // Legges dagen før programstart, så det går ut av 30-dagersvinduet av seg selv.
  const declared = declaredBaseline(user);
  if (declared && user.planEpoch) {
    const n = dayNum(user.planEpoch.toISOString()) - 1;
    if (n >= todayN - 120 && n < todayN) history.push({ date: isoDay(n), distanceKm: declared.km, hard: false });
  }
  const ranToday = history.some((r) => dayNum(r.date) === todayN);
  const startN = Math.max(opts.startN ?? todayN, ranToday ? todayN + 1 : todayN);

  // Rullering: lagrede kommende økter regnes som om de blir løpt som planlagt.
  if (opts.assumeStored) {
    const stored = await prisma.plannedSession.findMany({
      where: { userId: user.id, status: { in: ["planned", "moved"] }, workoutId: null, date: { gte: noonUtc(todayN) } },
      select: { date: true, type: true, plannedDistanceKm: true, lightWeek: true },
    });
    for (const s of stored) {
      const n = dayNum(s.date.toISOString());
      if (n >= startN) continue;
      history.push({
        date: isoDay(n),
        distanceKm: s.plannedDistanceKm ?? 5,
        hard: HARD_TYPES.has(s.type) || (s.type === "long" && !s.lightWeek),
      });
    }
  }

  // Typisk rolig tempo: medianen av nylige turer i rolig puls
  const recent = runs.filter((w) => dayNum(osloDay(w.startTime)) >= todayN - 60 && (w.distanceKm ?? 0) >= 2 && (w.avgPaceSecPerKm ?? 0) > 0);
  const easyOnes = recent.filter((w) => w.avgHr == null || w.avgHr <= zone2Max + 3);
  const easyPaceSec =
    median((easyOnes.length >= 3 ? easyOnes : recent.length >= 3 ? recent : []).map((w) => w.avgPaceSecPerKm!)) ?? declared?.paceSec ?? null;

  // 10 km-tempo fra prognosen (bare hvis den bygger på ferske turer)
  let tenKPaceSec: number | null = null;
  try {
    const cur = (await computeFitness(user)).prediction.current;
    if (cur && dayNum(cur.date) >= todayN - 60) tenKPaceSec = cur.predictedSec / 10;
  } catch {
    tenKPaceSec = null;
  }

  // Lette uker: hvor mange uker på rad uten lett uke rett før første planuke?
  const firstMon = mondayOf(startN);
  const before = await prisma.plannedSession.findMany({
    where: { userId: user.id, date: { gte: noonUtc(firstMon - 21), lt: noonUtc(firstMon + 7) } },
    select: { date: true, status: true, lightWeek: true, title: true, type: true },
  });
  const inWeek = (mon: number) => before.filter((s) => mondayOf(dayNum(s.date.toISOString())) === mon && s.type !== "race");
  const isLight = (list: typeof before) => list.some((s) => s.lightWeek || /lett uke/i.test(s.title));
  let weeksSinceLight = 0;
  for (let m = firstMon - 7; m >= firstMon - 21; m -= 7) {
    const list = inWeek(m);
    const future = m + 6 >= todayN;
    const trained = list.some((s) => s.status === "completed") || (future && list.length > 0);
    if (!trained || isLight(list)) break;
    weeksSinceLight++;
  }
  const cur = inWeek(firstMon);
  const currentWeekLight = cur.length > 0 ? isLight(cur) : undefined;

  const lastTest = await prisma.plannedSession.findFirst({
    where: { userId: user.id, type: "test", status: "completed" },
    orderBy: { date: "desc" },
    select: { date: true },
  });

  const input: EngineInput = {
    today,
    startDate: isoDay(startN),
    trainingDays: trainingDays(user),
    goals,
    history,
    zones,
    easyPaceSec,
    tenKPaceSec,
    weeks: opts.weeks ?? horizonWeeks(goals, startN),
    epochMonday: user.planEpoch ? user.planEpoch.toISOString().slice(0, 10) : isoDay(firstMon),
    weeksSinceLight,
    currentWeekLight,
    lastTestDate: lastTest ? lastTest.date.toISOString().slice(0, 10) : null,
  };
  return { input, todayN, startN };
}

function sessionRow(userId: number, s: EngineSession): Prisma.PlannedSessionCreateManyInput {
  return {
    userId,
    week: s.week,
    phase: s.phase,
    phaseName: s.phaseName,
    type: s.type,
    slot: s.slot,
    title: s.title,
    description: s.description,
    targetZone: s.targetZone,
    targetPaceMinSec: s.paceMinSec ?? null,
    targetPaceMaxSec: s.paceMaxSec ?? null,
    plannedDistanceKm: s.distanceKm,
    date: noonUtc(dayNum(s.date)),
    status: "planned",
    goalId: s.goalId,
    origin: "engine",
    lightWeek: s.light,
    expectedLoad: s.load,
    limitNote: s.limitNote ?? null,
  };
}

/** Siste dag i detaljvinduet: fire uker fra og med inneværende uke. */
const detailEnd = (todayN: number) => mondayOf(todayN) + 7 * DETAIL_WEEKS - 1;

const isFixedRow = (s: { type: string; goal?: { kind: string } | null }) => s.type === "race" || (s.type === "test" && s.goal?.kind === "date");

/**
 * Programuke 1 (planEpoch) holder ukenumrene sammenhengende på tvers av gamle
 * planer, AI-planer og motorens plan:
 *  - ligger det økter i inneværende eller kommende uker, følger nummereringen dem;
 *  - ellers fortsetter den etter høyeste ukenummer som er brukt.
 */
async function alignEpoch(user: User, todayN: number): Promise<User> {
  const curMon = mondayOf(todayN);
  const rows = await prisma.plannedSession.findMany({
    where: { userId: user.id },
    select: { date: true, week: true, status: true, type: true, goal: { select: { kind: true } } },
    orderBy: { date: "asc" },
  });
  const regular = rows.filter((r) => !isFixedRow(r));
  let epochN = user.planEpoch ? dayNum(user.planEpoch.toISOString()) : curMon;
  const ahead = regular.filter((r) => dayNum(r.date.toISOString()) >= curMon);
  const anchor = ahead.find((r) => r.status === "planned") ?? ahead[0];
  if (anchor) {
    epochN = mondayOf(dayNum(anchor.date.toISOString())) - (anchor.week - 1) * 7;
  } else {
    const maxPast = regular.reduce((m, r) => Math.max(m, r.week), 0);
    if ((curMon - epochN) / 7 + 1 <= maxPast) epochN = curMon - maxPast * 7;
  }
  if (user.planEpoch && dayNum(user.planEpoch.toISOString()) === epochN) return user;
  return prisma.user.update({ where: { id: user.id }, data: { planEpoch: noonUtc(epochN) } });
}

/**
 * 10 %-taket mot det som FAKTISK er løpt: hopper brukeren over turer, kan en
 * lagret økt bli lengre enn taket tillater. Da kortes den ned (samme økt,
 * notater og samtaler beholdes) med en forklaring. Gjelder motorens økter.
 */
async function enforceCeilingOnStored(userId: number, history: EngineRun[], todayN: number): Promise<number> {
  const stored = await prisma.plannedSession.findMany({
    where: { userId, origin: "engine", status: { in: ["planned", "moved"] }, workoutId: null, date: { gte: noonUtc(todayN) } },
    include: { goal: { select: { kind: true } } },
    orderBy: { date: "asc" },
  });
  const runs = toDayRuns(history);
  let changed = 0;
  for (const s of stored) {
    const n = dayNum(s.date.toISOString());
    let km = s.plannedDistanceKm ?? 0;
    if (!isFixedRow(s) && km > 0) {
      const max = ceilingKm(runs, n, restartFloor(runs, n));
      if (km > max + 0.05) {
        const longest = longestIn(runs, n - WINDOW_DAYS, n - 1);
        const why = longest > 0 ? `taket er 10 % over lengste tur siste 30 dager (${fmtKm(longest)} km)` : "ingen turer siste 30 dager, så planen starter forsiktig";
        const swap = (t: string) => t.split(`${fmtKm(km)} km`).join(`${fmtKm(max)} km`);
        await prisma.plannedSession.update({
          where: { id: s.id },
          data: {
            plannedDistanceKm: max,
            title: swap(s.title),
            description: swap(s.description),
            limitNote: `Kortet ned fra ${fmtKm(km)} til ${fmtKm(max)} km: ${why}.`,
            expectedLoad: s.expectedLoad != null ? Math.round(((s.expectedLoad * max) / km) * 10) / 10 : null,
          },
        });
        km = max;
        changed++;
      }
    }
    runs.push({ n, km, hard: HARD_TYPES.has(s.type) || (s.type === "long" && !s.lightWeek) });
  }
  return changed;
}

/**
 * Rullering: sørg for at det alltid ligger økter fire uker fram. Lagrede økter
 * røres ikke – det legges bare til uker som mangler. Løpsdager og delmål
 * lagres med en gang, også når de ligger langt fram. Returnerer antall nye økter.
 */
export async function ensurePlan(userId: number, today?: string): Promise<number> {
  let user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.mustOnboard) return 0;
  const day = today ?? osloDay(new Date());
  const todayN = dayNum(day);
  await ensureUserGoals(user, day);
  user = await alignEpoch((await prisma.user.findUnique({ where: { id: userId } }))!, todayN);

  // Hold lagrede økter innenfor taket, målt mot det som faktisk er løpt
  const actual = await engineContext(user, { today: day });
  await enforceCeilingOnStored(userId, actual.input.history, todayN);

  const curMon = mondayOf(todayN);
  const end = detailEnd(todayN);
  const stored = await prisma.plannedSession.findMany({
    where: { userId, date: { gte: noonUtc(curMon) } },
    select: { id: true, date: true, type: true, week: true, goalId: true, goal: { select: { kind: true } } },
  });
  const regular = stored.filter((s) => !isFixedRow(s)).map((s) => dayNum(s.date.toISOString()));
  const lastRegular = regular.length ? Math.max(...regular) : null;

  // Første dag som mangler økter: uka etter siste lagrede uke (eller i dag)
  const startN = lastRegular == null ? todayN : mondayOf(lastRegular) + 7;
  const ctx = await engineContext(user, { today: day, startN, assumeStored: true });
  const plan = generatePlan(ctx.input);

  // Løpsdager som alt er lagret: hold ukenummeret i takt med resten av planen
  const fixedStored = stored.filter(isFixedRow);
  for (const f of plan.sessions.filter((s) => s.fixed)) {
    const row = fixedStored.find((r) => r.goalId === f.goalId);
    if (row && row.week !== f.week) await prisma.plannedSession.update({ where: { id: row.id }, data: { week: f.week } });
  }
  const fixedGoals = new Set(fixedStored.map((s) => s.goalId));
  const rows = plan.sessions
    .filter((s) => (s.fixed ? !fixedGoals.has(s.goalId) : dayNum(s.date) <= end))
    .map((s) => sessionRow(userId, s));
  if (rows.length === 0) return 0;
  await prisma.plannedSession.createMany({ data: rows });
  return rows.length;
}

/**
 * Bytt ut den kommende planen: fjern kommende, ikke-fullførte økter og legg
 * inn motorens plan fra i dag. Brukes når et mål eller treningsdagene endres.
 * Fullførte, koblede og hoppet-over-økter beholdes.
 */
export async function replanFromToday(userId: number, today?: string): Promise<{ created: number; removed: number; plan: EnginePlan }> {
  let user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new Error("Bruker finnes ikke");
  const day = today ?? osloDay(new Date());
  const todayN = dayNum(day);
  await ensureUserGoals(user, day);
  // Ukenumrene følger det som blir stående igjen (fortid), ikke økter som skal byttes ut
  user = await alignEpoch((await prisma.user.findUnique({ where: { id: userId } }))!, todayN);

  const ctx = await engineContext(user, { today: day });
  const plan = generatePlan(ctx.input);
  const end = detailEnd(todayN);
  const rows = plan.sessions.filter((s) => s.fixed || dayNum(s.date) <= end).map((s) => sessionRow(userId, s));

  const removed = await prisma.$transaction(async (tx) => {
    const del = await tx.plannedSession.deleteMany({
      where: { userId, status: { in: ["planned", "moved"] }, workoutId: null, date: { gte: noonUtc(ctx.startN) } },
    });
    if (rows.length) await tx.plannedSession.createMany({ data: rows });
    return del.count;
  });
  return { created: rows.length, removed, plan };
}

// ───────────────────────── Skisse og forhåndsvisning ─────────────────────────

export interface OutlineWeek {
  monday: string;
  week: number;
  phaseKey: string;
  phaseName: string;
  goalId: number | null;
  light: boolean;
  km: number;
  detail: boolean;
  sessions: { date: string; type: string; title: string; distanceKm: number; load: number; hard: boolean; limitNote?: string }[];
}

const toOutline = (w: EngineWeek): OutlineWeek => ({
  monday: w.monday,
  week: w.week,
  phaseKey: w.phaseKey,
  phaseName: w.phaseName,
  goalId: w.goalId,
  light: w.light,
  km: w.km,
  detail: w.detail,
  sessions: w.sessions.map((s) => ({ date: s.date, type: s.type, title: s.title, distanceKm: s.distanceKm, load: s.load, hard: s.hard, limitNote: s.limitNote })),
});

/** Hele veien videre: fire uker i detalj og resten som skisse, slik motoren ser det i dag. */
export async function planOutline(user: User, today?: string) {
  const ctx = await engineContext(user, { today });
  const plan = generatePlan(ctx.input);
  return { weeks: plan.weeks.map(toOutline), spans: plan.spans, steering: plan.steering, warnings: plan.warnings };
}

export interface PlanPreview {
  /** Én setning som sier hva som endres. */
  summary: string;
  changedWeeks: number;
  firstChange: string | null;
  /** Lagrede kommende økter som byttes ut, og hvor mange som kommer i stedet. */
  sessionsRemoved: number;
  sessionsAdded: number;
  warnings: string[];
  current: OutlineWeek[];
  proposed: OutlineWeek[];
  spans: EnginePlan["spans"];
  steering: EnginePlan["steering"];
}

/**
 * Vis hva som endres hvis målene blir `goals` – uten å lagre noe.
 * Sammenligner motorens plan med dagens mål mot planen med de nye målene,
 * uke for uke.
 */
export async function previewGoals(user: User, goals: EngineGoal[], change: { verb: "add" | "update" | "remove"; goal: EngineGoal }, today?: string): Promise<PlanPreview> {
  const day = today ?? osloDay(new Date());
  const currentGoals = (await prisma.goal.findMany({ where: { userId: user.id } })).map(toEngineGoal);
  const startN = dayNum(day);
  const weeks = Math.max(horizonWeeks(currentGoals, startN), horizonWeeks(goals, startN));
  const base = await engineContext(user, { today: day, weeks });
  const cur = generatePlan(base.input);
  const next = generatePlan({ ...base.input, goals });

  let changedWeeks = 0;
  let firstChange: string | null = null;
  next.weeks.forEach((w, i) => {
    const o = cur.weeks[i];
    const differs = !o || o.phaseKey !== w.phaseKey || o.light !== w.light || Math.abs(o.km - w.km) >= 0.5 || o.goalId !== w.goalId;
    if (differs) {
      changedWeeks++;
      firstChange ??= w.monday;
    }
  });

  const end = detailEnd(base.todayN);
  const sessionsRemoved = await prisma.plannedSession.count({
    where: { userId: user.id, status: { in: ["planned", "moved"] }, workoutId: null, date: { gte: noonUtc(base.startN) } },
  });
  const sessionsAdded = next.sessions.filter((s) => s.fixed || dayNum(s.date) <= end).length;

  const g = change.goal;
  const when = g.date ? ` ${shortDateNo(dayNum(g.date))}` : "";
  const head = change.verb === "add" ? `Lagt til «${g.title}»${when}.` : change.verb === "remove" ? `Fjernet «${g.title}».` : `Endret «${g.title}»${when}.`;
  const parts: string[] = [head];
  if (changedWeeks === 0) {
    parts.push(g.kind === "habit" ? "Vanemål følges opp uke for uke, men legger ikke til trening." : "Planen blir som før.");
  } else {
    parts.push(`${changedWeeks} ${changedWeeks === 1 ? "uke" : "uker"} endres, den første starter ${shortDateNo(dayNum(firstChange!)).replace(/\.$/, "")}.`);
    const taper = next.spans.find((s) => s.phaseKey === "taper" && s.goalId === g.id);
    if (taper && change.verb !== "remove") {
      const before = next.weeks.filter((w) => w.monday < taper.from);
      const peak = before.length ? Math.max(...before.map((w) => w.km)) : 0;
      if (peak > 0) parts.push(`Toppuke på ${fmtKm(Math.round(peak))} km.`);
      parts.push(`Nedtrapping fra ${shortDateNo(dayNum(taper.from)).replace(/\.$/, "")}.`);
    } else if (change.verb === "remove" && !next.spans.some((s) => s.phaseKey === "race")) {
      parts.push("Planen går tilbake til grunntrening.");
    }
  }

  return {
    summary: parts.join(" "),
    changedWeeks,
    firstChange,
    sessionsRemoved,
    sessionsAdded,
    warnings: next.warnings,
    current: cur.weeks.map(toOutline),
    proposed: next.weeks.map(toOutline),
    spans: next.spans,
    steering: next.steering,
  };
}

/** Rullering for alle brukere som er ferdige med oppstarten. Feil for én bruker stopper ikke de andre. */
export async function ensurePlansForAllUsers(): Promise<number> {
  const users = await prisma.user.findMany({ where: { mustOnboard: false }, select: { id: true } });
  let created = 0;
  for (const u of users) {
    try {
      created += await ensurePlan(u.id);
    } catch (e) {
      console.error(`Rullering av plan feilet for bruker ${u.id}:`, e);
    }
  }
  return created;
}

/** Fokus til oversikten: hva styrer planen nå, og hvor i blokka/fasen er vi? */
export async function currentFocus(user: User, today?: string) {
  const day = today ?? osloDay(new Date());
  const todayN = dayNum(day);
  const goals = await prisma.goal.findMany({ where: { userId: user.id } });
  const upcoming = goals
    .filter((g) => g.kind === "date" && g.priority === "main" && g.status === "active" && g.date && dayNum(g.date.toISOString()) >= todayN)
    .sort((a, b) => a.date!.getTime() - b.date!.getTime())[0];
  const def = goals.find((g) => g.kind === "default");

  // Hvor i blokka er vi? Tell uker siden siste lette uke blant lagrede økter.
  const curMon = mondayOf(todayN);
  const recent = await prisma.plannedSession.findMany({
    where: { userId: user.id, date: { gte: noonUtc(curMon - 21), lt: noonUtc(curMon + 7) } },
    select: { date: true, lightWeek: true, phaseName: true },
    orderBy: { date: "asc" },
  });
  const byWeek = (m: number) => recent.filter((s) => mondayOf(dayNum(s.date.toISOString())) === m);
  const thisWeek = byWeek(curMon);
  let blockWeek: number | null = null;
  if (thisWeek.length > 0) {
    if (thisWeek.some((s) => s.lightWeek)) blockWeek = 4;
    else {
      let n = 1;
      for (let m = curMon - 7; m >= curMon - 21; m -= 7) {
        const list = byWeek(m);
        if (list.length === 0 || list.some((s) => s.lightWeek)) break;
        n++;
      }
      blockWeek = Math.min(3, n);
    }
  }
  const offsets = dayOffsets(trainingDays(user));
  return {
    kind: upcoming ? "date" : "default",
    goalId: (upcoming ?? def)?.id ?? null,
    title: upcoming?.title ?? def?.title ?? "Bli en bedre løper",
    date: upcoming?.date ?? null,
    distanceKm: upcoming?.distanceKm ?? null,
    daysLeft: upcoming?.date ? dayNum(upcoming.date.toISOString()) - todayN : null,
    phaseName: thisWeek[thisWeek.length - 1]?.phaseName ?? null,
    blockWeek,
    lightWeek: thisWeek.some((s) => s.lightWeek),
    runsPerWeek: offsets.length,
  };
}

// ───────────────────────── Oppstart av ny bruker ─────────────────────────

export interface OnboardingAnswers {
  typicalDistanceKm?: number;
  typicalPace?: string; // f.eks. "6:30"
  raceName?: string;
  /** Valgfri: uten løpsdato trener brukeren mot det stående målet. */
  raceDate?: string; // ISO yyyy-mm-dd
  raceDistanceKm?: number;
  daysPerWeek: number;
  maxHr?: number;
  restHr?: number;
  other?: string;
}

// Fornuftige standard-treningsdager ut fra antall økter per uke
export const DAYS_BY_COUNT: Record<number, string[]> = {
  1: ["Wed"],
  2: ["Tue", "Sat"],
  3: ["Tue", "Thu", "Sun"],
  4: ["Mon", "Tue", "Thu", "Sat"],
  5: ["Mon", "Tue", "Wed", "Thu", "Sat"],
  6: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sun"],
  7: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
};

/**
 * Start en bruker: lagre svarene, opprett målene og lag planen med motoren.
 * Ingen AI og ingen API-nøkkel trengs. Løpsdato er valgfri.
 */
export async function onboardUser(user: User, answers: OnboardingAnswers): Promise<{ created: number; summary: string; warnings: string[] }> {
  const fail = (msg: string): never => {
    const e = new Error(msg);
    e.name = "ValidationError";
    throw e;
  };
  const today = osloDay(new Date());
  const todayN = dayNum(today);
  const count = Math.round(Number(answers.daysPerWeek));
  if (!(count >= 1 && count <= 7)) fail("Velg 1–7 økter i uka.");
  const maxHr = Number(answers.maxHr) > 0 ? Math.round(Number(answers.maxHr)) : user.maxHr;
  const restHr = Number(answers.restHr) > 0 ? Math.round(Number(answers.restHr)) : user.restHr;
  if (maxHr < 120 || maxHr > 230 || restHr < 25 || restHr > 110 || restHr >= maxHr) fail("Makspuls eller hvilepuls ser ikke riktig ut.");

  let raceN: number | null = null;
  if (answers.raceDate) {
    raceN = /^\d{4}-\d{2}-\d{2}$/.test(answers.raceDate) ? dayNum(answers.raceDate) : NaN;
    if (!Number.isFinite(raceN) || isoDay(raceN as number) !== answers.raceDate) fail("Ugyldig løpsdato.");
    if ((raceN as number) < todayN) fail("Løpsdatoen må være i dag eller senere.");
    if (!(Number(answers.raceDistanceKm) > 0)) fail("Løpet trenger en distanse.");
  }

  const fresh = await prisma.user.update({
    where: { id: user.id },
    data: {
      maxHr,
      restHr,
      trainingDaysJson: JSON.stringify(DAYS_BY_COUNT[count]),
      onboardingAnswersJson: JSON.stringify(answers),
      mustOnboard: false,
      goalsMigratedAt: user.goalsMigratedAt ?? new Date(),
    },
  });
  await ensureUserGoals(fresh, today);

  if (raceN != null) {
    const km = Number(answers.raceDistanceKm);
    const title = answers.raceName?.trim() || `${fmtKm(km)} km ${shortDateNo(raceN)}`;
    const same = await prisma.goal.findFirst({ where: { userId: user.id, kind: "date", status: "active", date: noonUtc(raceN) } });
    if (same) await prisma.goal.update({ where: { id: same.id }, data: { title, distanceKm: km, priority: "main" } });
    else await prisma.goal.create({ data: { userId: user.id, kind: "date", title, date: noonUtc(raceN), distanceKm: km, priority: "main", status: "active" } });
  }

  const { created, plan } = await replanFromToday(user.id, today);
  const summary =
    raceN != null
      ? `Planen teller bakover fra ${shortDateNo(raceN)}: fire uker ligger klare i detalj, og resten fylles på uke for uke.`
      : "Du trener for å bli en bedre løper: tre uker som bygger, så én lettere. Fire uker ligger klare, og planen fylles på uke for uke.";
  return { created, summary, warnings: plan.warnings };
}

/** Lengste tillatte tur på en gitt dag (10 %-taket), målt mot løpte turer og lagrede økter før den dagen. */
export async function maxKmFor(user: User, dayN: number): Promise<number> {
  const ctx = await engineContext(user, { startN: dayN, assumeStored: true });
  const runs = toDayRuns(ctx.input.history);
  return ceilingKm(runs, dayN, restartFloor(runs, dayN));
}
