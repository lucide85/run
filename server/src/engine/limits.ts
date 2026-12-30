/**
 * De fire grensene planmotoren håndhever – i kode, ikke av AI-en:
 *
 *  1. Ingen tur mer enn 10 % lengre enn den lengste de siste 30 dagene.
 *  2. En lettere uke minst hver fjerde uke.
 *  3. Aldri to harde dager på rad.
 *  4. Nedtrappingen kutter distansen med 41–60 % og beholder farten.
 *
 * Fila har to deler: små regnestykker motoren bruker når den bygger planen,
 * og uavhengige kontroller (check*) som leser en ferdig plan og melder brudd.
 * Kontrollene brukes av testene og kan kjøres mot hvilken som helst plan.
 */
import { dayNum } from "./days.js";
import type { EngineGoal, EnginePlan, EngineRun, EngineSession, EngineWeek, SessionKind } from "./types.js";

export const GROW_LIMIT = 1.1;
export const WINDOW_DAYS = 30;
/** Startgulv når det ikke finnes turer å regne 10 % av (ny bruker / lang pause). */
export const BASE_FLOOR_KM = 3;
export const MAX_RESTART_KM = 6;
export const TAPER_CUT_MIN = 41;
export const TAPER_CUT_MAX = 60;

export interface DayRun {
  n: number;
  km: number;
  hard: boolean;
}

export function toDayRuns(history: EngineRun[]): DayRun[] {
  return history
    .filter((r) => Number.isFinite(r.distanceKm) && r.distanceKm > 0)
    .map((r) => ({ n: dayNum(r.date), km: r.distanceKm, hard: !!r.hard }));
}

/** Lengste tur i [fromN, toN] (begge inkludert). 0 hvis ingen. */
export function longestIn(runs: DayRun[], fromN: number, toN: number): number {
  let mx = 0;
  for (const r of runs) if (r.n >= fromN && r.n <= toN && r.km > mx) mx = r.km;
  return mx;
}

/**
 * Startgulvet: uten turer siste 30 dager finnes det ingenting å ta 10 % av.
 * Da tillates 3 km – eller halvparten av lengste tur siste 90 dager, maks 6 km –
 * så en som har hatt en pause ikke må starte helt fra null.
 */
export function restartFloor(runs: DayRun[], atN: number): number {
  const longest90 = longestIn(runs, atN - 90, atN - 1);
  if (longest90 <= 0) return BASE_FLOOR_KM;
  return Math.min(MAX_RESTART_KM, Math.max(BASE_FLOOR_KM, longest90 * 0.5));
}

/** Rund ned til én desimal (slik at avrunding aldri bryter et tak). */
export function floor1(x: number): number {
  return Math.floor(x * 10 + 1e-6) / 10;
}

/** Taket for en tur på dag n: 10 % over lengste tur de 30 dagene før – aldri under startgulvet. */
export function ceilingKm(runs: DayRun[], n: number, floorKm: number): number {
  const longest = longestIn(runs, n - WINDOW_DAYS, n - 1);
  return floor1(Math.max(longest * GROW_LIMIT, floorKm));
}

/**
 * Hard økt = kvalitet, test, løp – eller en «ekte» langtur (minst 80 % av
 * lengste tur siste 30 dager). En kort langtur i lett uke eller nedtrapping
 * regnes ikke som hard.
 */
export function isHardSession(type: SessionKind, km: number, longest30: number): boolean {
  if (type === "quality" || type === "test" || type === "race") return true;
  if (type === "long") return longest30 <= 0 ? km >= BASE_FLOOR_KM : km >= 0.8 * longest30;
  return false;
}

// ───────────────────────── Uavhengige kontroller ─────────────────────────

export interface Violation {
  rule: "tak" | "lett-uke" | "harde-dager" | "nedtrapping";
  date?: string;
  message: string;
}

/** Faste hendelser (løpsdag, delmål) er brukerens valg og kan ikke kortes ned av taket. */
function isFixed(s: EngineSession, goals: EngineGoal[]): boolean {
  if (s.type === "race") return true;
  return s.type === "test" && goals.some((g) => g.id === s.goalId && g.kind === "date");
}

/** Regel 1: hver planlagt tur ≤ 10 % over lengste tur de 30 dagene før (historikk + plan). */
export function checkCeiling(plan: EnginePlan, history: EngineRun[], goals: EngineGoal[], planStart: string): Violation[] {
  const out: Violation[] = [];
  const runs = toDayRuns(history);
  const floorKm = restartFloor(runs, dayNum(planStart));
  const sorted = [...plan.sessions].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const s of sorted) {
    const n = dayNum(s.date);
    if (!isFixed(s, goals)) {
      const max = ceilingKm(runs, n, floorKm);
      if (s.distanceKm > max + 1e-9) {
        out.push({ rule: "tak", date: s.date, message: `${s.title}: ${s.distanceKm} km > taket ${max} km` });
      }
    }
    runs.push({ n, km: s.distanceKm, hard: s.hard });
  }
  return out;
}

/** Regel 3: aldri to harde dager på rad – regnet på nytt fra type og distanse, ikke fra motorens eget flagg. */
export function checkHardDays(plan: EnginePlan, history: EngineRun[]): Violation[] {
  const out: Violation[] = [];
  const runs = toDayRuns(history);
  const hardDays = new Set<number>(runs.filter((r) => r.hard).map((r) => r.n));
  const sorted = [...plan.sessions].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const s of sorted) {
    const n = dayNum(s.date);
    const hard = isHardSession(s.type, s.distanceKm, longestIn(runs, n - WINDOW_DAYS, n - 1));
    if (hard !== s.hard) {
      out.push({ rule: "harde-dager", date: s.date, message: `${s.title}: hard-flagget (${s.hard}) stemmer ikke med type/distanse` });
    }
    if (hard && hardDays.has(n - 1)) {
      out.push({ rule: "harde-dager", date: s.date, message: `${s.title}: hard økt dagen etter en hard dag` });
    }
    if (hard) hardDays.add(n);
    runs.push({ n, km: s.distanceKm, hard });
  }
  return out;
}

/**
 * Regel 2: i hvert vindu på fire uker er minst én lett – og en lett uke er
 * faktisk lettere: ≤ 90 % av den største normale uka blant de tre ukene før.
 * (Den siste normale uka alene sier for lite – den kan være kortet ned fordi
 * en langtur måtte vike for et delmål dagen etter.) Løpsdagen og delmål er
 * brukerens egne, faste valg og telles ikke med i den lette uka.
 */
export function checkLightWeeks(weeks: EngineWeek[], weeksSinceLightBefore = 0): Violation[] {
  const out: Violation[] = [];
  let run = weeksSinceLightBefore;
  // Normale uker så langt: [ukeindeks, km]. Første uke kan være påbegynt og brukes ikke.
  const normal: [number, number][] = [];
  weeks.forEach((w, i) => {
    const km = w.sessions.filter((s) => s.type !== "race" && !(w.light && s.fixed)).reduce((a, s) => a + s.distanceKm, 0);
    const recent = normal.filter(([j]) => j >= i - 3).map(([, k]) => k);
    const prevNormalKm = recent.length ? Math.max(...recent) : null;
    if (w.light) {
      run = 0;
      // Første uke kan være påbegynt (færre økter) – da sier ikke summen noe.
      if (i > 0 && prevNormalKm != null && km > prevNormalKm * 0.9 + 1e-9) {
        out.push({ rule: "lett-uke", date: w.monday, message: `Lett uke på ${km.toFixed(1)} km er ikke lettere enn ${prevNormalKm.toFixed(1)} km` });
      }
    } else {
      run++;
      if (run > 3) out.push({ rule: "lett-uke", date: w.monday, message: `${run} uker på rad uten lett uke` });
      if (i > 0) normal.push([i, km]);
    }
  });
  return out;
}

/**
 * Regel 4: hver økt i nedtrappingen er kuttet 41–60 % mot samme økt i siste
 * normale uke, og farten er med (kvalitetsøkt eller stigningsløp) når
 * nedtrappingen er lang nok til det.
 */
export function checkTaper(plan: EnginePlan): Violation[] {
  const out: Violation[] = [];
  const taper = plan.sessions.filter((s) => s.phaseKey === "taper" && s.type !== "race" && s.type !== "test");
  for (const s of taper) {
    if (s.refKm == null || s.refKm <= 0) {
      out.push({ rule: "nedtrapping", date: s.date, message: `${s.title}: mangler referansedistanse` });
      continue;
    }
    const cut = (1 - s.distanceKm / s.refKm) * 100;
    // Taket (regel 1) går foran: har det kortet økten ytterligere, er det merket.
    const overCutOk = !!s.limitNote;
    if (cut < TAPER_CUT_MIN - 1e-6 || (cut > TAPER_CUT_MAX + 1e-6 && !overCutOk)) {
      out.push({ rule: "nedtrapping", date: s.date, message: `${s.title}: kutt ${cut.toFixed(1)} % (skal være 41–60 %)` });
    }
  }
  // Farten beholdes: per mål med nedtrapping på minst 8 dager
  const byGoal = new Map<number | null, EngineSession[]>();
  for (const s of taper) byGoal.set(s.goalId, [...(byGoal.get(s.goalId) ?? []), s]);
  for (const [goalId, list] of byGoal) {
    const span = plan.spans.find((sp) => sp.phaseKey === "taper" && sp.goalId === goalId);
    if (!span) continue;
    const days = dayNum(span.to) - dayNum(span.from) + 1;
    if (days < 8 || list.length < 2) continue;
    const hasSpeed = list.some((s) => s.type === "quality" || /stigningsløp|konkurransefart/i.test(s.description));
    if (!hasSpeed) out.push({ rule: "nedtrapping", date: span.from, message: "Nedtrappingen mangler fart (kvalitet eller stigningsløp)" });
  }
  return out;
}

/** Alle fire kontrollene samlet. */
export function checkPlan(
  plan: EnginePlan,
  ctx: { history: EngineRun[]; goals: EngineGoal[]; planStart: string; weeksSinceLight?: number }
): Violation[] {
  return [
    ...checkCeiling(plan, ctx.history, ctx.goals, ctx.planStart),
    ...checkLightWeeks(plan.weeks, ctx.weeksSinceLight ?? 0),
    ...checkHardDays(plan, ctx.history),
    ...checkTaper(plan),
  ];
}
