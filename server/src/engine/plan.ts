/**
 * Planmotoren: ren TypeScript uten AI, database eller klokke.
 *
 * Inn: mål, nylige turer, treningsdager og dagens dato. Ut: daterte økter.
 * Samme inndata gir alltid samme plan, så motoren kan testes uten API-nøkkel.
 *
 * Slik tenker den:
 *  - Uten datomål (eller når det er langt unna) styrer det stående målet:
 *    rullerende blokker med tre uker som bygger og én lettere.
 *  - Et datomål teller bakover fra dagen: bygging (inntil 8 uker), spissing
 *    (inntil 7 uker), nedtrapping (8–14 dager), måldag, restitusjon.
 *    Er tiden knapp kortes byggingen først, så spissingen.
 *  - Nærmeste hovedmål styrer; senere mål tar over etter tur.
 *  - De fire grensene i limits.ts håndheves mens planen bygges.
 */
import { dayNum, dayOffsets, isoDay, mondayOf, shortDateNo } from "./days.js";
import {
  GROW_LIMIT,
  WINDOW_DAYS,
  ceilingKm,
  floor1,
  isHardSession,
  longestIn,
  restartFloor,
  toDayRuns,
  type DayRun,
} from "./limits.js";
import type {
  EngineGoal,
  EngineInput,
  EnginePlan,
  EngineSession,
  EngineWeek,
  PhaseKey,
  PhaseSpan,
  SessionKind,
} from "./types.js";

/** Så mange uker lagres som ferdige økter; resten vises som skisse. */
export const DETAIL_WEEKS = 4;
export const BUILD_MAX_WEEKS = 8;
export const SHARPEN_MAX_WEEKS = 7;
const MIN_RUN_KM = 2;
const DEFAULT_LONG_CAP_KM = 12;

export const PHASE_NUM: Record<PhaseKey, number> = { default: 1, build: 2, sharpen: 3, taper: 4, race: 4, recovery: 5 };
export const PHASE_NAME: Record<PhaseKey, string> = {
  default: "Grunntrening",
  build: "Bygging",
  sharpen: "Spissing",
  taper: "Nedtrapping",
  race: "Nedtrapping",
  recovery: "Restitusjon",
};
export const DEFAULT_GOAL_TITLE = "Bli en bedre løper";

// ───────────────────────── Små hjelpere ─────────────────────────

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round05 = (x: number) => Math.round(x * 2) / 2;
const floor05 = (x: number) => Math.floor(x * 2 + 1e-6) / 2;
const round1 = (x: number) => Math.round(x * 10) / 10;
/** 3.5 → «3,5», 4 → «4» (norsk desimalkomma). */
export const fmtKm = (x: number) => String(round1(x)).replace(".", ",");
const fmtPace = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

/** Nedtrappingens lengde (dager) ut fra distansen: 8–14 dager. */
export function taperDaysFor(km?: number | null): number {
  if (!km) return 10;
  if (km <= 5) return 8;
  if (km <= 10) return 10;
  if (km <= 21.5) return 12;
  return 14;
}
/** Restitusjon etter måldagen: én til to rolige uker. */
export function recoveryDaysFor(km?: number | null): number {
  if (!km || km <= 10) return 7;
  if (km <= 21.5) return 10;
  return 14;
}
const restDaysAfter = (km?: number | null) => (km && km > 5 ? 2 : 1);
/** Lengste langtur planen sikter mot før et løp på gitt distanse. */
export function peakLongFor(km?: number | null): number {
  if (!km) return DEFAULT_LONG_CAP_KM;
  return clamp(km <= 10 ? km * 1.2 : km * 0.9, 8, 32);
}

/** Neste trinn på langturen: helst et pent halvkilometer-tall, men aldri over «wanted». */
function niceStep(wanted: number, level: number): number {
  const f5 = floor05(wanted);
  if (f5 >= level * 1.05 || f5 >= wanted - 1e-6) return f5;
  return floor1(wanted);
}

// ───────────────────────── Ukeroller ─────────────────────────

type Role = "easy" | "quality" | "long";

/**
 * Fordel roller på treningsdagene: langtur helst i helga, kvalitet på dagen
 * lengst unna langturen (og aldri nabodag – heller ikke over ukeskiftet).
 */
export function weekRoles(offsets: number[]): Role[] {
  const n = offsets.length;
  if (n === 1) return ["long"];
  const longOff = offsets.includes(6) ? 6 : offsets.includes(5) ? 5 : offsets[n - 1];
  const circ = (a: number, b: number) => Math.min(Math.abs(a - b), 7 - Math.abs(a - b));
  let qOff: number | null = null;
  let best = 1;
  for (const o of offsets) {
    if (o === longOff) continue;
    const d = circ(o, longOff);
    if (d >= 2 && d > best) {
      best = d;
      qOff = o;
    }
  }
  return offsets.map((o) => (o === longOff ? "long" : o === qOff ? "quality" : "easy"));
}

// ───────────────────────── Lette uker ─────────────────────────

/**
 * Når skal uka være lett fram mot en nedtrapping? k = uker igjen til uka
 * nedtrappingen starter i (k = 1 er uka rett før), c = uker på rad uten lett uke.
 * Regelen (aldri fire uker på rad uten lett uke) er absolutt; innenfor den
 * velges mønsteret som gir tre gode uker rett før nedtrappingen og færrest
 * korte blokker. Løst med dynamisk programmering – lite, og gir samme svar
 * uansett hvilken uke planen lages i.
 */
const BLOCK_PENALTY = [3, 2, 0.5, 0]; // lett uke etter 0/1/2/3 normale uker
const nearPenalty = (k: number) => (k === 1 ? 4 : k === 2 ? 3 : k === 3 ? 2.5 : 0);
const lightMemo = new Map<number, number>();
function lightCost(k: number, c: number): number {
  if (k <= 0) return 0;
  const key = k * 4 + c;
  const hit = lightMemo.get(key);
  if (hit !== undefined) return hit;
  const light = BLOCK_PENALTY[c] + nearPenalty(k) + 1 + lightCost(k - 1, 0);
  const normal = c >= 3 ? Infinity : lightCost(k - 1, c + 1);
  const v = Math.min(light, normal);
  lightMemo.set(key, v);
  return v;
}
export function lightBeforeTaper(k: number, c: number): boolean {
  if (c >= 3) return true;
  const light = BLOCK_PENALTY[c] + nearPenalty(k) + 1 + lightCost(k - 1, 0);
  return light < lightCost(k - 1, c + 1);
}

// ───────────────────────── Tidslinja ─────────────────────────

interface Span {
  from: number;
  to: number;
  key: PhaseKey;
  goal: EngineGoal;
}

/** Tell bakover fra hvert hovedmål med dato. Dager som ikke dekkes er grunntrening. */
function buildTimeline(goals: EngineGoal[], startN: number, warnings: string[]): Span[] {
  const mains = goals
    .filter((g) => g.kind === "date" && g.priority === "main" && g.status !== "cancelled" && !!g.date)
    .sort((a, b) => dayNum(a.date!) - dayNum(b.date!));
  const spans: Span[] = [];
  let prevEnd = -Infinity;
  let prevGoal: EngineGoal | null = null;
  for (const g of mains) {
    const D = dayNum(g.date!);
    const recovery = recoveryDaysFor(g.distanceKm);
    if (D + recovery < startN) continue; // helt ferdig – påvirker ikke planen lenger
    if (D >= startN) {
      const earliest = Math.max(startN, prevEnd + 1);
      const avail = Math.max(0, D - earliest);
      const taperFull = taperDaysFor(g.distanceKm);
      const taper = Math.min(taperFull, avail);
      const weeks = Math.floor((avail - taper) / 7);
      const sharpen = Math.min(SHARPEN_MAX_WEEKS, weeks);
      const build = Math.min(BUILD_MAX_WEEKS, weeks - sharpen);
      const taperFrom = D - taper;
      let sharpenFrom = taperFrom - 7 * sharpen;
      let buildFrom = sharpenFrom - 7 * build;
      // Er tiden for knapp til full oppkjøring, styrer målet fra første dag:
      // dagene som ikke fyller en hel uke legges til den første fasen.
      const short = weeks < BUILD_MAX_WEEKS + SHARPEN_MAX_WEEKS;
      if (short && build > 0) buildFrom = earliest;
      else if (short && taperFrom > earliest) sharpenFrom = earliest;
      if (build > 0) spans.push({ from: buildFrom, to: sharpenFrom - 1, key: "build", goal: g });
      if (sharpenFrom < taperFrom) spans.push({ from: sharpenFrom, to: taperFrom - 1, key: "sharpen", goal: g });
      if (taper > 0) spans.push({ from: taperFrom, to: D - 1, key: "taper", goal: g });
      spans.push({ from: D, to: D, key: "race", goal: g });

      if (prevGoal && D - prevEnd < 14) {
        warnings.push(
          `«${prevGoal.title}» og «${g.title}» ligger tett. Velg ett hovedmål – det andre kan bli et delmål (en hard økt).`
        );
      } else if (taper < 8) {
        warnings.push(`«${g.title}»: bare ${avail} dager igjen – for kort til en full nedtrapping.`);
      } else if (build < BUILD_MAX_WEEKS && weeks < BUILD_MAX_WEEKS + SHARPEN_MAX_WEEKS) {
        const parts = [build > 0 ? `${build} uker bygging` : "ingen bygging", sharpen > 0 ? `${sharpen} uker spissing` : "ingen spissing"];
        warnings.push(`«${g.title}»: kort tid – ${parts.join(", ")} og ${taper} dager nedtrapping.`);
      }
    }
    spans.push({ from: D + 1, to: D + recovery, key: "recovery", goal: g });
    prevEnd = D + recovery;
    prevGoal = g;
  }
  return spans;
}

// ───────────────────────── Kvalitetsøkter ─────────────────────────

interface QualityDef {
  title: string;
  desc: string;
  kind: "threshold" | "interval" | "race";
}
const BUILD_MENU: QualityDef[] = [
  { title: "Terskel 4 × 3 min", desc: "10–15 min oppvarming + 4 × 3 min terskel / 2 min rolig pause + nedjogg", kind: "threshold" },
  { title: "Intervall 6 × 400 m", desc: "Oppvarming + 6 × 400 m intervall / 90 sek pause + nedjogg", kind: "interval" },
  { title: "Terskel 5 × 3 min", desc: "10–15 min oppvarming + 5 × 3 min terskel / 2 min rolig pause + nedjogg", kind: "threshold" },
  { title: "Terskel 2 × 8 min", desc: "Oppvarming + 2 × 8 min terskel / 3 min pause + nedjogg", kind: "threshold" },
  { title: "Intervall 8 × 400 m", desc: "Oppvarming + 8 × 400 m intervall / 90 sek pause + nedjogg", kind: "interval" },
  { title: "Terskel 3 × 6 min", desc: "Oppvarming + 3 × 6 min terskel / 2 min pause + nedjogg", kind: "threshold" },
  { title: "20 min terskel", desc: "Oppvarming + 20 min sammenhengende terskel + nedjogg", kind: "threshold" },
];
const LIGHT_QUALITY: QualityDef = {
  title: "Terskel 3 × 3 min (lett uke)",
  desc: "Oppvarming + 3 × 3 min terskel / 2 min rolig pause + nedjogg. Lett uke: færre drag, samme fart.",
  kind: "threshold",
};
const rp = (reps: string, pause: string): QualityDef => ({
  title: `${reps} konkurransefart`,
  desc: `Oppvarming + ${reps} i konkurransefart / ${pause} pause + nedjogg`,
  kind: "race",
});
const SHARPEN_MENU: Record<"short" | "mid" | "long", QualityDef[]> = {
  short: [rp("6 × 400 m", "90 sek"), rp("5 × 600 m", "90 sek"), rp("4 × 800 m", "2 min"), rp("3 × 1000 m", "2 min")],
  mid: [rp("5 × 800 m", "2 min"), rp("4 × 1000 m", "2 min"), rp("3 × 2000 m", "3 min"), rp("5 × 1000 m", "2 min")],
  long: [rp("3 × 2 km", "3 min"), rp("2 × 4 km", "4 min"), rp("3 × 3 km", "3 min"), rp("4 × 2 km", "3 min")],
};
const TAPER_QUALITY: Record<"short" | "mid" | "long", QualityDef> = {
  short: { title: "4 × 400 m konkurransefart (lett)", desc: "Oppvarming + 4 × 400 m i konkurransefart / 90 sek pause. Kort og friskt – farten holdes ved like.", kind: "race" },
  mid: { title: "3 × 800 m konkurransefart (lett)", desc: "Oppvarming + 3 × 800 m i konkurransefart / 2 min pause. Kort og friskt – farten holdes ved like.", kind: "race" },
  long: { title: "3 × 1 km konkurransefart (lett)", desc: "Oppvarming + 3 × 1 km i konkurransefart / 2 min pause. Kort og friskt – farten holdes ved like.", kind: "race" },
};
const distClass = (km?: number | null): "short" | "mid" | "long" => (!km || km <= 5 ? (km ? "short" : "mid") : km <= 12 ? "mid" : "long");

// ───────────────────────── Selve motoren ─────────────────────────

export function generatePlan(input: EngineInput): EnginePlan {
  const todayN = dayNum(input.today);
  const startN = Math.max(todayN, input.startDate ? dayNum(input.startDate) : todayN);
  const offsets = dayOffsets(input.trainingDays as readonly string[]);
  const roles = weekRoles(offsets);
  const W = Math.round(clamp(input.weeks ?? 12, 1, 120));
  const firstMon = mondayOf(startN);
  const epochMon = input.epochMonday ? mondayOf(dayNum(input.epochMonday)) : firstMon;
  const warnings: string[] = [];

  const goals = input.goals.filter((g) => g.status !== "cancelled");
  const defaultGoal = goals.find((g) => g.kind === "default") ?? null;
  const timeGoal = goals.find((g) => g.kind === "time" && g.status === "active") ?? null;
  const distGoal =
    goals
      .filter((g) => g.kind === "distance" && g.status === "active" && (g.distanceKm ?? 0) > 0)
      .sort((a, b) => b.distanceKm! - a.distanceKm!)[0] ?? null;

  const spans = buildTimeline(goals, startN, warnings);
  const spanAt = (n: number) => spans.find((s) => n >= s.from && n <= s.to) ?? null;
  const keyAt = (n: number): PhaseKey => spanAt(n)?.key ?? "default";

  // Faste harde dager: løpsdagene (hovedmål) og delmålene (sekundære datomål).
  const raceDays = new Map<number, EngineGoal>();
  for (const s of spans) if (s.key === "race") raceDays.set(s.from, s.goal);
  const eventDays = new Map<number, EngineGoal>();
  for (const g of goals) {
    if (g.kind !== "date" || g.priority !== "secondary" || g.status !== "active" || !g.date) continue;
    const n = dayNum(g.date);
    if (n >= startN && !raceDays.has(n) && !eventDays.has(n)) eventDays.set(n, g);
  }
  const fixedHard = new Set<number>([...raceDays.keys(), ...eventDays.keys()]);

  // Turer så langt (løpt, eller lagret plan som regnes som gitt)
  const runs: DayRun[] = toDayRuns(input.history);
  const floorKm = restartFloor(runs, startN);
  const longest30AtStart = longestIn(runs, startN - WINDOW_DAYS, startN - 1);
  const longest90 = longestIn(runs, startN - 90, startN - 1);
  const runs30 = runs.filter((r) => r.n >= startN - WINDOW_DAYS && r.n < startN).length;

  // «Nivået» = hvor lang langturen er nå. Starter på det brukeren faktisk har løpt.
  let level = longest30AtStart > 0 ? longest30AtStart : floorKm / GROW_LIMIT;
  let c = Math.round(clamp(input.weeksSinceLight ?? 0, 0, 3));
  let lastTestN = input.lastTestDate ? dayNum(input.lastTestDate) : -1e9;
  const easyFrom = (longKm: number) => Math.max(MIN_RUN_KM, round05(0.6 * longKm));
  const qualityFrom = (longKm: number) => round05(clamp(0.7 * longKm, 4, 10));
  // Referanseuka nedtrappingen kutter fra: siste normale uke.
  let ref = { long: level, easy: easyFrom(level), quality: qualityFrom(level) };

  // Pulssoner og tempo
  const zone = (i: number) => input.zones.find((z) => z.zone === i);
  const zr = (a: number, b: number) => {
    const za = zone(a);
    const zb = zone(b);
    const label = a === b ? `Sone ${a}` : `Sone ${a}–${b}`;
    return za && zb ? `${label} (${za.min}–${zb.max})` : label;
  };
  const ZONE_EASY = zr(2, 2);
  const ZONE_THRESHOLD = zr(3, 4);
  const ZONE_INTERVAL = zr(4, 5);
  const ZONE_RACE = "Konkurranse (Sone 3–4)";
  const easyPace = input.easyPaceSec && input.easyPaceSec > 0 ? input.easyPaceSec : null;
  const tenK = input.tenKPaceSec && input.tenKPaceSec > 0 ? input.tenKPaceSec : null;
  const racePaceFor = (g: EngineGoal | null): number | null => {
    if (g?.targetTimeSec && g.distanceKm) return g.targetTimeSec / g.distanceKm;
    if (tenK && g?.distanceKm) return tenK * Math.pow(g.distanceKm / 10, 0.06);
    return tenK;
  };
  const loadOf = (type: SessionKind, km: number, structured: boolean): number => {
    const base = easyPace ?? 420;
    const pace = type === "race" || type === "test" ? base - 45 : structured ? base - 20 : base;
    const weight = type === "race" ? 3.5 : type === "test" ? 3.3 : structured ? 2.7 : 2;
    return Math.round(((km * pace) / 60) * weight);
  };

  const sessions: EngineSession[] = [];
  const weeks: EngineWeek[] = [];
  const hardOn = (n: number) => fixedHard.has(n) || runs.some((r) => r.n === n && r.hard);
  /** Kan dag n være hard uten å bryte «aldri to harde dager på rad»? */
  const canBeHard = (n: number) => !hardOn(n - 1) && !fixedHard.has(n + 1);

  for (let w = 0; w < W; w++) {
    const mon = firstMon + 7 * w;
    const sun = mon + 6;
    const weekNo = Math.max(1, 1 + Math.round((mon - epochMon) / 7));
    const dayNs = offsets.map((o) => mon + o);
    const keys = dayNs.map(keyAt);
    const raceInWeek = [...raceDays.keys()].some((n) => n >= mon && n <= sun);
    const soft = keys.filter((k) => k === "taper" || k === "recovery" || k === "race").length;
    const naturalLight = raceInWeek || soft * 2 >= dayNs.length;

    // Uker igjen til uka neste nedtrapping starter i
    const nextTaper = spans.filter((s) => s.key === "taper" && s.from > sun).sort((a, b) => a.from - b.from)[0];
    const k = nextTaper ? Math.round((mondayOf(nextTaper.from) - mon) / 7) : null;

    let light: boolean;
    if (naturalLight) light = true;
    else if (w === 0 && input.currentWeekLight !== undefined) light = input.currentWeekLight;
    else if (k !== null && k >= 1) light = lightBeforeTaper(k, c);
    else light = c >= 3;

    // Tak for langturen i denne fasen
    const leadSpan = dayNs.map(spanAt).filter((s): s is Span => !!s && (s.key === "build" || s.key === "sharpen")).pop() ?? null;
    const cap = leadSpan
      ? Math.max(peakLongFor(leadSpan.goal.distanceKm), 0)
      : Math.max(DEFAULT_LONG_CAP_KM, Math.min(25, longest90), distGoal?.distanceKm ?? 0);

    const ready = level >= 5 && (w >= 2 || runs30 >= 4);
    // Delmål i uka: det ER ukas harde økt. Det kommer i stedet for annen trening,
    // ikke i tillegg – ellers får uka en ekstra hard tur og langt flere kilometer enn planlagt.
    const eventNs = [...eventDays.keys()].filter((n) => n >= mon && n <= sun && n >= startN);
    const eventWeek = eventNs.length > 0;
    const eventKm = eventNs.reduce((a, n) => a + (eventDays.get(n)!.distanceKm || 5), 0);
    const eventOnTrainingDay = eventNs.some((n) => dayNs.includes(n));
    const eventTitle = eventWeek ? eventDays.get(eventNs[0])!.title : "";
    // Faller en test i denne (lette) uka? Da kortes langturen mer, så uka fortsatt er lett.
    const qIdx = roles.indexOf("quality");
    const qDay = qIdx >= 0 ? dayNs[qIdx] : null;
    const testWeek =
      light && ready && !eventWeek && qDay !== null && qDay >= startN && keyAt(qDay) === "default" && qDay - lastTestN >= (timeGoal ? 21 : 49);

    let longKm: number;
    // Et delmål i en lett uke er en hard økt, akkurat som en test: langturen kortes like mye.
    if (light) longKm = Math.max(MIN_RUN_KM, floor05(level * (testWeek || eventWeek ? 0.5 : 0.75)));
    else longKm = niceStep(level < cap ? Math.min(cap, level * GROW_LIMIT) : cap, level);
    const easyKm = easyFrom(longKm);
    const qualityKm = light ? round05(clamp(0.7 * level, 4, 10) * 0.8) : qualityFrom(longKm);

    // Ukeplan når uka har et delmål (og ellers er en vanlig uke): uka får aldri flere kilometer
    // enn den ville hatt uten delmålet. Kvalitetsøkten blir en rolig tur. Ligger delmålet på en
    // dag du ellers ikke trener, faller den turen bort så lenge uka fortsatt blir stor nok.
    // Er uka likevel for stor, kortes langturen, og til slutt de rolige turene.
    const evPlan = new Map<number, { km: number; rest?: boolean; note?: string }>();
    const ordinaryKey = (k: PhaseKey) => k === "default" || k === "build" || k === "sharpen";
    if (eventWeek && keys.every(ordinaryKey)) {
      const because = `«${eventTitle}» er ukas harde økt.`;
      let budget = 0;
      let seen = 0;
      const items: { n: number; role: Role; km: number; locked: boolean }[] = [];
      dayNs.forEach((n, i) => {
        if (n < startN) return;
        const role = roles[i];
        let km: number;
        if (role === "long") km = longKm;
        else if (role === "quality") km = qualityKm;
        else {
          seen++;
          if (light && seen > 2) return;
          km = seen === 1 ? easyKm : Math.max(MIN_RUN_KM, round05(0.5 * longKm));
        }
        budget += km;
        if (eventDays.has(n)) return;
        // Langturen dagen før/etter delmålet blir uansett en rolig tur (aldri to harde dager på rad)
        const nextTo = eventNs.some((e) => Math.abs(e - n) === 1);
        if (role === "long" && nextTo && !light) items.push({ n, role, km: round05(0.6 * longKm), locked: true });
        else items.push({ n, role, km: role === "quality" ? easyKm : km, locked: false });
      });
      const q = items.find((x) => x.role === "quality");
      const rest = eventKm + items.reduce((a, x) => a + (x === q ? 0 : x.km), 0);
      if (q && !eventOnTrainingDay && Math.min(rest, budget) >= 0.85 * budget) {
        evPlan.set(q.n, { km: 0, rest: true });
        items.splice(items.indexOf(q), 1);
      }
      let over = eventKm + items.reduce((a, x) => a + x.km, 0) - budget;
      const long = items.find((x) => x.role === "long" && !x.locked);
      if (over > 0.25 && long) {
        const to = Math.max(easyKm, floor05(long.km - over));
        over -= long.km - to;
        if (to < long.km) evPlan.set(long.n, { km: to, note: `Kortere langtur: ${because}` });
        long.km = to;
      }
      for (const x of items) {
        if (x.role !== "quality") continue;
        if (over > 0.25) {
          over -= x.km;
          evPlan.set(x.n, { km: 0, rest: true });
        } else evPlan.set(x.n, { km: x.km, note: `Rolig i stedet for kvalitetsøkt: ${because}` });
      }
      for (const x of items) {
        if (over <= 0.25 || x.role !== "easy") continue;
        const to = Math.max(MIN_RUN_KM, floor05(x.km - over));
        over -= x.km - to;
        if (to < x.km) evPlan.set(x.n, { km: to, note: `Kortere tur: ${because}` });
      }
      // Resten av dagene går som planlagt
      // (langturen ved siden av delmålet gjøres om til rolig tur av regelen om harde dager)
      for (const x of items) if (!evPlan.has(x.n) && !x.locked) evPlan.set(x.n, { km: x.km });
    }

    const weekSessions: EngineSession[] = [];
    let easySeen = 0;

    const push = (
      n: number,
      slot: number,
      type: SessionKind,
      title: string,
      description: string,
      km: number,
      o: {
        zone: string;
        pace?: [number, number] | null;
        key: PhaseKey;
        goal: EngineGoal | null;
        structured?: boolean;
        limitNote?: string;
        refKm?: number;
        fixed?: boolean;
      }
    ): EngineSession => {
      const hard = isHardSession(type, km, longestIn(runs, n - WINDOW_DAYS, n - 1));
      const s: EngineSession = {
        date: isoDay(n),
        week: weekNo,
        slot,
        type,
        title,
        description,
        distanceKm: round1(km),
        targetZone: o.zone,
        hard,
        load: loadOf(type, km, !!o.structured),
        phase: PHASE_NUM[o.key],
        phaseKey: o.key,
        phaseName: PHASE_NAME[o.key],
        goalId: o.goal?.id ?? defaultGoal?.id ?? null,
        light,
        fixed: !!o.fixed,
      };
      if (o.pace) {
        s.paceMinSec = Math.round(o.pace[0]);
        s.paceMaxSec = Math.round(o.pace[1]);
      }
      if (o.limitNote) s.limitNote = o.limitNote;
      if (o.refKm != null) {
        s.refKm = round1(o.refKm);
        s.cutPct = Math.round((1 - s.distanceKm / o.refKm) * 100);
      }
      weekSessions.push(s);
      runs.push({ n, km: s.distanceKm, hard });
      return s;
    };

    /** Regel 1: kort ned til taket, og si fra når det skjer. */
    const capKm = (n: number, km: number): { km: number; note?: string } => {
      const max = ceilingKm(runs, n, floorKm);
      if (km <= max + 1e-9) return { km };
      const longest = longestIn(runs, n - WINDOW_DAYS, n - 1);
      const why =
        longest > 0
          ? `taket er 10 % over lengste tur siste 30 dager (${fmtKm(longest)} km)`
          : `ingen turer siste 30 dager, så planen starter forsiktig`;
      return { km: max, note: `Kortet ned fra ${fmtKm(km)} til ${fmtKm(max)} km: ${why}.` };
    };
    const easyPaceRange: [number, number] | null = easyPace ? [easyPace - 10, easyPace + 20] : null;
    const easySession = (n: number, slot: number, km0: number, key: PhaseKey, goal: EngineGoal | null, strides: boolean, extraNote?: string) => {
      const { km, note } = capKm(n, Math.max(MIN_RUN_KM, km0));
      const t = strides ? `${fmtKm(km)} km rolig + stigningsløp` : `${fmtKm(km)} km rolig${light ? " (lett uke)" : ""}`;
      const d = strides ? `${fmtKm(km)} km rolig + 4–6 × 20 sek stigningsløp` : `${fmtKm(km)} km rolig. Du skal kunne snakke hele veien.`;
      return push(n, slot, "easy", t, d, km, {
        zone: ZONE_EASY,
        pace: easyPaceRange,
        key,
        goal,
        limitNote: [extraNote, note].filter(Boolean).join(" ") || undefined,
      });
    };

    const fixedInWeek = [...fixedHard].filter((n) => n >= mon && n <= sun);
    const allDays = [...new Set([...dayNs, ...fixedInWeek])].sort((a, b) => a - b);

    for (const n of allDays) {
      if (n < startN) continue;
      const i = dayNs.indexOf(n);
      const slot = i >= 0 ? i + 1 : offsets.length + 1;

      // ── Løpsdagen ──
      const raceGoal = raceDays.get(n);
      if (raceGoal) {
        const km = raceGoal.distanceKm && raceGoal.distanceKm > 0 ? raceGoal.distanceKm : 10;
        const rpace = racePaceFor(raceGoal);
        const target = raceGoal.targetTimeSec ? ` Målet er ${fmtPace(raceGoal.targetTimeSec / km)} per km.` : "";
        push(n, slot, "race", `🏁 ${raceGoal.title}`, `Start kontrollert de første kilometerne, finn rytmen, og øk mot slutten om du har overskudd.${target}`, km, {
          zone: ZONE_RACE,
          pace: rpace ? [rpace - 7, rpace + 8] : null,
          key: "race",
          goal: raceGoal,
          structured: true,
          fixed: true,
        });
        continue;
      }
      // ── Delmål: en hard økt/test på datoen ──
      const eventGoal = eventDays.get(n);
      if (eventGoal) {
        const km = eventGoal.distanceKm && eventGoal.distanceKm > 0 ? eventGoal.distanceKm : 5;
        const rpace = racePaceFor(eventGoal);
        push(n, slot, "test", eventGoal.title, `Delmål: løp dette som en hard økt og en test av formen – ikke som et løp du trapper ned til.`, km, {
          zone: ZONE_RACE,
          pace: rpace ? [rpace - 5, rpace + 10] : null,
          key: keyAt(n),
          goal: eventGoal,
          structured: true,
          fixed: true,
        });
        continue;
      }
      if (i < 0) continue;

      const role = roles[i];
      const ev = evPlan.get(n);
      if (ev?.rest) continue;
      // Delmål i en uke med nedtrapping eller restitusjon: ligger det på en dag du ellers ikke
      // trener, tar det plassen til kvalitetsdagen, så uka ikke får en ekstra tur.
      if (eventWeek && !evPlan.size && role === "quality" && !eventOnTrainingDay && !keys.every(ordinaryKey)) continue;
      const span = spanAt(n);
      const key: PhaseKey = span?.key ?? "default";
      const goal = span?.goal ?? null;

      // ── Restitusjon: hvile først, så bare rolige turer ──
      if (key === "recovery" && span) {
        const after = n - (span.from - 1);
        if (after <= restDaysAfter(span.goal.distanceKm)) continue;
        const km0 = Math.max(MIN_RUN_KM, round05(0.5 * (role === "long" ? ref.long : ref.easy)));
        const { km, note } = capKm(n, km0);
        push(n, slot, "easy", `Restitusjon: ${fmtKm(km)} km rolig`, `Helt rolig etter «${span.goal.title}». Kroppen henter seg inn – ingen fart denne uka.`, km, {
          zone: zr(1, 2),
          pace: easyPace ? [easyPace, easyPace + 40] : null,
          key,
          goal,
          limitNote: note,
        });
        continue;
      }

      // ── Nedtrapping: kutt distansen 41–60 %, behold farten ──
      if (key === "taper" && span) {
        const left = span.to + 1 - n; // dager til måldagen
        const cut = left <= 7 ? 0.55 : 0.45;
        const refKm = role === "long" ? ref.long : role === "quality" ? ref.quality : ref.easy;
        const want = Math.max(1, round1(refKm * (1 - cut)));
        const { km, note } = capKm(n, want);
        const cutTxt = `Nedtrapping: ${Math.round((1 - km / refKm) * 100)} % kortere enn i toppuka.`;
        const cls = distClass(span.goal.distanceKm);
        const rpace = racePaceFor(span.goal);
        if (left === 1) {
          push(n, slot, "easy", `Åpningsøkt: ${fmtKm(km)} km rolig + stigningsløp`, `${fmtKm(km)} km helt rolig + 3–4 × 15 sek stigningsløp. Bare for å våkne – løpet er i morgen. ${cutTxt}`, km, {
            zone: ZONE_EASY,
            pace: easyPaceRange,
            key,
            goal,
            refKm,
            limitNote: note,
          });
        } else if (role === "quality" && left >= 3 && ready && !eventWeek && canBeHard(n)) {
          const q = TAPER_QUALITY[cls];
          push(n, slot, "quality", q.title, `${q.desc} Totalt ca. ${fmtKm(km)} km. ${cutTxt}`, km, {
            zone: ZONE_THRESHOLD,
            pace: rpace ? [rpace - 5, rpace + 8] : null,
            key,
            goal,
            structured: true,
            refKm,
            limitNote: note,
          });
        } else if (role === "long") {
          // Uten egen kvalitetsdag holdes farten ved like med stigningsløp
          const tail = roles.includes("quality") ? "" : " Avslutt med 4 × 20 sek stigningsløp.";
          push(n, slot, "long", `Langtur ${fmtKm(km)} km (nedtrapping)`, `${fmtKm(km)} km rolig.${tail} ${cutTxt}`, km, {
            zone: ZONE_EASY,
            pace: easyPaceRange,
            key,
            goal,
            refKm,
            limitNote: note,
          });
        } else {
          const strides = role === "quality" || !roles.includes("quality");
          push(
            n,
            slot,
            "easy",
            strides ? `${fmtKm(km)} km rolig + stigningsløp (nedtrapping)` : `${fmtKm(km)} km rolig (nedtrapping)`,
            strides ? `${fmtKm(km)} km rolig + 4 × 20 sek stigningsløp. ${cutTxt}` : `${fmtKm(km)} km rolig. ${cutTxt}`,
            km,
            { zone: ZONE_EASY, pace: easyPaceRange, key, goal, refKm, limitNote: note }
          );
        }
        continue;
      }

      // ── Vanlige uker: grunntrening, bygging og spissing ──
      if (role === "long") {
        // I en uke med delmål kan langturen være kortet ned (se ukeplanen over)
        const wantLong = ev ? ev.km : longKm;
        const eventNote = ev?.note;
        const { km, note: capNote } = capKm(n, wantLong);
        const note = [eventNote, capNote].filter(Boolean).join(" ") || undefined;
        const wouldBeHard = isHardSession("long", km, longestIn(runs, n - WINDOW_DAYS, n - 1));
        if (wouldBeHard && !canBeHard(n)) {
          easySession(n, slot, round05(0.6 * km), key, goal, false, "Gjort om til rolig tur: aldri to harde dager på rad.");
        } else if (eventNote && km <= easyKm + 1e-9) {
          easySession(n, slot, km, key, goal, false, eventNote);
        } else {
          const reached = distGoal && key === "default" && km >= (distGoal.distanceKm ?? Infinity) - 1e-9;
          push(
            n,
            slot,
            "long",
            `Langtur ${fmtKm(km)} km${light ? " (lett uke)" : ""}`,
            `${fmtKm(km)} km rolig${light ? " – lett uke, kortere enn sist." : "."}${reached ? ` Dette er distansen i målet «${distGoal!.title}»!` : ""}`,
            km,
            { zone: ZONE_EASY, pace: easyPaceRange, key, goal, limitNote: note }
          );
          // En langtur som er kortet ned for delmålet senker ikke nivået
          if (!light && wantLong >= longKm) level = km;
        }
        continue;
      }

      if (role === "quality" && eventWeek) {
        easySession(n, slot, ev ? ev.km : easyKm, key, goal, false, ev?.note ?? `Rolig i stedet for kvalitetsøkt: «${eventTitle}» er ukas harde økt.`);
        continue;
      }
      if (role === "quality") {
        const sinceTest = n - lastTestN;
        const testDue = testWeek && sinceTest >= (timeGoal ? 21 : 49);
        const wantQuality = key === "default" ? !light && (!!timeGoal || c >= 1) : true;
        const hardOk = canBeHard(n);

        if (testDue && hardOk) {
          // 5 km-test (eller 3 km når taket ikke rekker): 1 km oppvarming + test + 1 km nedjogg
          const max = ceilingKm(runs, n, floorKm);
          const wish = timeGoal?.distanceKm && timeGoal.distanceKm <= 5 ? timeGoal.distanceKm : 5;
          const testKm = wish + 2 <= max ? wish : 3 + 2 <= max ? 3 : 0;
          if (testKm > 0) {
            const shortened = testKm < wish ? `Testen er ${fmtKm(testKm)} km i stedet for ${fmtKm(wish)} km: 10 %-taket rekker ikke lenger ennå.` : undefined;
            push(n, slot, "test", `${fmtKm(testKm)} km-test`, `10 min rolig oppvarming, så ${fmtKm(testKm)} km så jevnt og raskt du klarer. Rolig nedjogg. Tiden viser framgangen og brukes til å justere tempoene dine.`, testKm + 2, {
              zone: ZONE_INTERVAL,
              pace: tenK ? [tenK - 25, tenK - 5] : null,
              key,
              goal,
              structured: true,
              limitNote: shortened,
            });
            lastTestN = n;
            continue;
          }
        }
        if (ready && wantQuality && hardOk) {
          let q: QualityDef;
          if (light) q = LIGHT_QUALITY;
          else if (key === "sharpen" && span) q = SHARPEN_MENU[distClass(span.goal.distanceKm)][Math.floor((n - span.from) / 7) % 4];
          else if (key === "build" && span) q = BUILD_MENU[Math.floor((n - span.from) / 7) % BUILD_MENU.length];
          // Tidsmål uten dato: annenhver uke drag i målfart, ellers terskel/intervall
          else if (timeGoal && weekNo % 2 === 0) q = SHARPEN_MENU[distClass(timeGoal.distanceKm)][Math.floor(weekNo / 2) % 4];
          else q = BUILD_MENU[weekNo % BUILD_MENU.length];
          const { km, note } = capKm(n, qualityKm);
          const rpace = racePaceFor(span?.goal ?? timeGoal);
          const pace: [number, number] | null =
            q.kind === "race" ? (rpace ? [rpace - 5, rpace + 8] : null) : tenK ? (q.kind === "interval" ? [tenK - 20, tenK - 5] : [tenK + 5, tenK + 20]) : null;
          push(n, slot, "quality", q.title, `${q.desc}. Totalt ca. ${fmtKm(km)} km.`.replace("..", "."), km, {
            zone: q.kind === "interval" ? ZONE_INTERVAL : ZONE_THRESHOLD,
            pace,
            key,
            goal,
            structured: true,
            limitNote: note,
          });
          continue;
        }
        const downgraded = ready && wantQuality && !hardOk ? "Kvalitetsøkten er gjort rolig: aldri to harde dager på rad." : undefined;
        easySession(n, slot, easyKm, key, goal, true, downgraded);
        continue;
      }

      // Rolig dag. I en lett uke med mange treningsdager blir de ekstra dagene hviledager –
      // ellers er ikke uka lettere når turene allerede er på minstelengden.
      easySeen++;
      if (light && easySeen > 2) continue;
      easySession(n, slot, ev ? ev.km : easySeen === 1 ? easyKm : Math.max(MIN_RUN_KM, round05(0.5 * longKm)), key, goal, false, ev?.note);
    }

    // Ukas fase: fasen til siste dag i uka med økt (løpsuka hører til nedtrappingen)
    const labelKey: PhaseKey = raceInWeek ? "taper" : (keys[keys.length - 1] ?? "default");
    const labelGoal = (raceInWeek ? [...raceDays.entries()].find(([n]) => n >= mon && n <= sun)?.[1] : spanAt(dayNs[dayNs.length - 1])?.goal) ?? null;
    const km = round1(weekSessions.reduce((a, s) => a + s.distanceKm, 0));
    weeks.push({
      monday: isoDay(mon),
      week: weekNo,
      phase: PHASE_NUM[labelKey],
      phaseKey: labelKey,
      phaseName: PHASE_NAME[labelKey],
      goalId: labelGoal?.id ?? defaultGoal?.id ?? null,
      light,
      km,
      detail: w < DETAIL_WEEKS,
      sessions: weekSessions,
    });
    sessions.push(...weekSessions);

    if (!light) ref = { long: Math.max(longKm, MIN_RUN_KM), easy: easyKm, quality: qualityKm };
    c = light ? 0 : c + 1;
  }

  // Ser målet realistisk ut? Sammenlign lengste tur før måldagen med distansen.
  const horizonEnd = firstMon + 7 * W - 1;
  for (const [D, g] of raceDays) {
    if (D < startN || D > horizonEnd || !g.distanceKm || g.distanceKm < 8) continue;
    const longestBefore = longestIn(runs, D - 45, D - 1);
    if (longestBefore < 0.65 * g.distanceKm) {
      warnings.push(
        `«${g.title}» ${shortDateNo(D)} ser krevende ut: lengste tur før måldagen blir ${fmtKm(longestBefore)} km, og løpet er ${fmtKm(g.distanceKm)} km. Vurder en senere dato eller en kortere distanse.`
      );
    }
  }

  const nowSpan = spanAt(startN);
  const steering = nowSpan
    ? { goalId: nowSpan.goal.id, kind: nowSpan.goal.kind, title: nowSpan.goal.title, phaseKey: nowSpan.key, phaseName: PHASE_NAME[nowSpan.key] }
    : {
        goalId: defaultGoal?.id ?? null,
        kind: "default" as const,
        title: defaultGoal?.title ?? DEFAULT_GOAL_TITLE,
        phaseKey: "default" as const,
        phaseName: PHASE_NAME.default,
      };

  const outSpans: PhaseSpan[] = spans
    .filter((s) => s.to >= firstMon && s.from <= horizonEnd)
    .sort((a, b) => a.from - b.from)
    .map((s) => ({ from: isoDay(s.from), to: isoDay(s.to), phaseKey: s.key, phaseName: PHASE_NAME[s.key], goalId: s.goal.id }));

  return { weeks, sessions, spans: outSpans, steering, warnings };
}
