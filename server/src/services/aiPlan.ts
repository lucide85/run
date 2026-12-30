import Anthropic from "@anthropic-ai/sdk";
import type { User } from "@prisma/client";
import { prisma } from "../db.js";
import { loadConfig } from "../config.js";
import { computeZones } from "../data/program.js";
import { qualitySuffix } from "./history.js";
import { osloDay } from "../lib/dates.js";
import { dayNum, isoDay, noonUtc, weekdayIdx, WEEKDAY_NO } from "../engine/days.js";
import { aiKeepSession, aiSessionDay, aiWeekLayout } from "../engine/aiWeeks.js";
import { DAYS_BY_COUNT } from "./planner.js";

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic({ apiKey: loadConfig().anthropic.apiKey });
  return client;
}
function model(): string {
  return loadConfig().anthropic.model || "claude-opus-4-8";
}

const WEEKDAY_OFFSET: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

function utcNoon(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12));
}
interface PlanSession {
  slot: number;
  type: "easy" | "quality" | "long" | "race";
  title: string;
  description: string;
  distanceKm?: number;
  targetZone?: string;
  paceMinSec?: number;
  paceMaxSec?: number;
}
interface PlanWeek {
  week: number;
  phase: number;
  phaseName: string;
  sessions: PlanSession[];
}

const PLAN_TOOL: Anthropic.Tool = {
  name: "create_training_plan",
  description: "Lag en fullstendig, periodisert treningsplan fram til løpsdato.",
  input_schema: {
    type: "object",
    properties: {
      summary: { type: "string", description: "Kort oppsummering av planen på norsk." },
      weeks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            week: { type: "number" },
            phase: { type: "number" },
            phaseName: { type: "string" },
            sessions: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  slot: { type: "number" },
                  type: { type: "string", enum: ["easy", "quality", "long", "race"] },
                  title: { type: "string" },
                  description: { type: "string" },
                  distanceKm: { type: "number" },
                  targetZone: { type: "string" },
                  paceMinSec: { type: "number", description: "Måltempo raskeste ende, sek/km" },
                  paceMaxSec: { type: "number", description: "Måltempo tregeste ende, sek/km" },
                },
                required: ["slot", "type", "title", "description"],
              },
            },
          },
          required: ["week", "phase", "phaseName", "sessions"],
        },
      },
    },
    required: ["summary", "weeks"],
  },
};

const SESSION_TYPES = new Set(["easy", "quality", "long", "race"]);

/**
 * Valider en plan (fra AI eller klient) FØR noe slettes/lagres. Kaster
 * ValidationError – slik at en ødelagt payload aldri kan koste brukeren planen.
 */
function validatePlanWeeks(weeks: unknown): asserts weeks is PlanWeek[] {
  const fail = (msg: string): never => {
    const e = new Error(msg);
    e.name = "ValidationError";
    throw e;
  };
  if (!Array.isArray(weeks) || weeks.length === 0) fail("Planen mangler uker.");
  for (const w of weeks as PlanWeek[]) {
    if (!w || typeof w.week !== "number" || !Number.isFinite(w.week)) fail("En uke mangler ukenummer.");
    if (typeof w.phase !== "number") fail(`Uke ${w.week}: mangler fase.`);
    if (typeof w.phaseName !== "string" || !w.phaseName) fail(`Uke ${w.week}: mangler fasenavn.`);
    if (!Array.isArray(w.sessions) || w.sessions.length === 0) fail(`Uke ${w.week}: mangler økter.`);
    for (const s of w.sessions) {
      if (!s || typeof s.slot !== "number") fail(`Uke ${w.week}: en økt mangler slot.`);
      if (!SESSION_TYPES.has(s.type)) fail(`Uke ${w.week}: ukjent økttype "${(s as { type?: unknown }).type}".`);
      if (typeof s.title !== "string" || !s.title) fail(`Uke ${w.week}: en økt mangler tittel.`);
      if (typeof s.description !== "string" || !s.description) fail(`Uke ${w.week}: en økt mangler beskrivelse.`);
    }
  }
}

// ============================ REGENERERING AV PROGRAM ============================
// Egen flyt: bygg om RESTEN av planen (fra i dag til løp) ut fra form + ønskede endringer.
// To steg: foreslå (ikke lagret) → godta (bytter ut fremtidige ikke-fullførte økter,
// beholder fullførte i historikken).

export interface RegenerateOptions {
  instructions?: string;
  raceName: string;
  raceDate: string; // ISO yyyy-mm-dd
  raceDistanceKm: number;
}

export interface RegenerateProposal {
  summary: string;
  weeks: PlanWeek[];
  raceName: string;
  raceDate: string;
  raceDistanceKm: number;
  weeksUntil: number;
}

/** Kompakt planlagt-vs-faktisk for siste fullførte økter – form-kontekst til AI. */
async function formSummary(user: User): Promise<string> {
  const zones = computeZones(user.maxHr, user.restHr);
  const done = await prisma.plannedSession.findMany({
    where: { userId: user.id, status: "completed" },
    orderBy: { date: "desc" },
    take: 10,
    include: { workout: true },
  });
  if (done.length === 0) return "(ingen fullførte økter ennå)";
  const fmtPace = (x?: number | null) =>
    x ? `${Math.floor(x / 60)}:${String(x % 60).padStart(2, "0")}` : "?";
  return done
    .reverse()
    .map((s) => {
      const plan = `plan ${s.targetZone ?? "sone ?"}${s.plannedDistanceKm ? `, ${s.plannedDistanceKm} km` : ""}`;
      const w = s.workout;
      const act = w
        ? `faktisk ${w.distanceKm?.toFixed(2) ?? "?"} km @ ${fmtPace(w.avgPaceSecPerKm)}/km, snittpuls ${w.avgHr ?? "?"}${qualitySuffix(s, w, zones)}`
        : "(ingen øktdata)";
      return `Uke ${s.week} [${s.type}] ${s.title}: ${plan} → ${act}`;
    })
    .join("\n");
}

function badInput(msg: string): never {
  const e = new Error(msg);
  e.name = "ValidationError";
  throw e;
}

/** Brukerens treningsdager som forskyvning fra mandag (0–6), sortert. */
function userDayOffsets(user: User): number[] {
  let days: string[] = DAYS_BY_COUNT[3];
  try {
    const d = user.trainingDaysJson ? (JSON.parse(user.trainingDaysJson) as unknown) : null;
    if (Array.isArray(d) && d.length) days = d.map(String);
  } catch {
    /* standard */
  }
  const offs = days.map((d) => WEEKDAY_OFFSET[d]).filter((n) => n !== undefined).sort((a, b) => a - b);
  return offs.length ? offs : [1, 3, 6];
}

/** Ukeoppsettet for en AI-plan: uke 1 er inneværende uke, siste uke er løpsuka. */
function layoutFor(raceIso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raceIso) || isoDay(dayNum(raceIso)) !== raceIso) badInput("Ugyldig løpsdato.");
  const today = osloDay(new Date());
  if (dayNum(raceIso) < dayNum(today)) badInput("Løpsdatoen må være i dag eller senere.");
  return aiWeekLayout(today, raceIso);
}

/** Lag et FORSLAG til ny plan fra i dag til løp (lagrer ingenting). */
export async function regeneratePlanProposal(user: User, opts: RegenerateOptions): Promise<RegenerateProposal> {
  // Ukene telles fra mandag til mandag, så siste uke alltid er løpsuka (feil 4).
  const L = layoutFor(opts.raceDate);
  const weeksUntil = L.weeks;
  const offsets = userDayOffsets(user);
  const daysPerWeek = offsets.length;
  const dayName = (n: number) => WEEKDAY_NO[weekdayIdx(n)];
  const slots = Array.from({ length: daysPerWeek }, (_, i) => i + 1);
  const slotDays = slots.map((slot) => `slot ${slot} = ${dayName(L.startMonday + offsets[slot - 1])}`).join(", ");
  const leftWeek1 = slots.filter((slot) => aiSessionDay(L, offsets, 1, slot) >= L.todayN);
  const beforeRace = slots.filter((slot) => aiSessionDay(L, offsets, weeksUntil, slot) < L.raceN);
  const list = (xs: number[]) => (xs.length ? xs.map((x) => `slot ${x}`).join(", ") : "ingen");
  const zoneLines = computeZones(user.maxHr, user.restHr)
    .map((z) => `Sone ${z.zone} (${z.name}): ${z.min}-${z.max} bpm`)
    .join("\n");
  const history = await formSummary(user);

  const prompt = `Bygg om RESTEN av løpeplanen min, fra og med i dag (${isoDay(L.todayN)}, ${dayName(L.todayN)}) og fram til løpet. Allerede fullførte økter beholdes som historikk – du planlegger kun tiden som gjenstår.

Utøver: ${user.nickname}
Oppdatert mål: ${opts.raceName} på ${opts.raceDistanceKm} km, ${dayName(L.raceN)} ${opts.raceDate}
Antall økter per uke: ${daysPerWeek} (${slotDays})
Makspuls ${user.maxHr}, hvilepuls ${user.restHr}.

UKENE: uke 1 er inneværende uke (mandag ${isoDay(L.startMonday)}), og uke ${weeksUntil} er løpsuka.
- I uke 1 gjenstår bare: ${list(leftWeek1)}. Økter på dager som er passert blir ikke lagret.
- I uke ${weeksUntil} ligger disse før løpet: ${list(beforeRace)}. Økter på eller etter løpsdagen blir ikke lagret – legg derfor ikke noe viktig der.

PULSSONER:
${zoneLines}

ØNSKEDE ENDRINGER FRA MEG:
${opts.instructions?.trim() || "(ingen spesifikke ønsker – bruk skjønn ut fra formen min)"}

FORM SÅ LANGT (planlagt vs. faktisk):
(Merk: for intervall-/kvalitetsøkter er snittpulsen for hele økten forventet å ligge under målsonen – pausene trekker den ned. Bruk «drag: …»/«min i sone …» der det finnes.)
${history}

Lag nøyaktig ${weeksUntil} uker (week 1..${weeksUntil}) med ${daysPerWeek} økter per uke (slot 1..${daysPerWeek}). Bruk fornuftig periodisering fram mot løpet (bygging → spissing → nedtrapping) og legg løpet (type "race", distanse ${opts.raceDistanceKm} km) som siste økt i siste uke. Hold de fleste øktene rolige (sone 2), vær konservativ og skadeforebyggende, og ta tydelig hensyn til formen min og ønskene over. Hold beskrivelsene korte (én–to setninger per økt).

I "summary": gi en OVERORDNET oppsummering på norsk av hva som endres sammenlignet med dagens plan, og hvorfor (3-6 korte punkter/setninger).`;

  const resp = await getClient().messages.create({
    model: model(),
    max_tokens: 16000,
    tools: [PLAN_TOOL],
    tool_choice: { type: "tool", name: "create_training_plan" },
    messages: [{ role: "user", content: prompt }],
  });

  // Kuttes svaret av lengdegrensen, mangler de siste ukene (og løpet). Si fra i stedet for å lagre en halv plan.
  if (resp.stop_reason === "max_tokens") {
    throw new Error("Planen ble for lang til å lages i ett svar. Prøv igjen, eller velg en løpsdato som ligger nærmere.");
  }

  for (const block of resp.content) {
    if (block.type === "tool_use" && block.name === "create_training_plan") {
      const input = block.input as { summary: string; weeks: PlanWeek[] };
      return {
        summary: input.summary,
        weeks: input.weeks,
        raceName: opts.raceName,
        raceDate: opts.raceDate,
        raceDistanceKm: opts.raceDistanceKm,
        weeksUntil,
      };
    }
  }
  throw new Error("AI klarte ikke å lage et planforslag. Prøv igjen.");
}

/**
 * Bruk et godkjent forslag: bytt ut fremtidige IKKE-fullførte økter (fra i dag),
 * behold fullførte i historikken, og oppdater målet.
 */
export async function applyRegeneratedPlan(
  user: User,
  weeks: PlanWeek[],
  opts: RegenerateOptions
): Promise<{ created: number; removed: number }> {
  // Valider klient-payloaden FØR noe slettes, og kjør delete+create i én
  // transaksjon – en ødelagt payload skal aldri kunne slette resten av planen.
  validatePlanWeeks(weeks);
  if (!(opts.raceDistanceKm > 0)) badInput("Løpet trenger en distanse.");
  const L = layoutFor(opts.raceDate);
  const raceDate = noonUtc(L.raceN);
  const offsets = userDayOffsets(user);

  const { created, removed } = await prisma.$transaction(async (tx) => {
    // Målet: endre det nærmeste kommende hovedmålet, eller opprett et nytt.
    const upcoming = await tx.goal.findFirst({
      where: { userId: user.id, kind: "date", priority: "main", status: "active", date: { gte: noonUtc(L.todayN) } },
      orderBy: { date: "asc" },
    });
    const goalData = { title: opts.raceName, date: raceDate, distanceKm: opts.raceDistanceKm };
    const goal = upcoming
      ? await tx.goal.update({ where: { id: upcoming.id }, data: goalData })
      : await tx.goal.create({ data: { userId: user.id, kind: "date", priority: "main", status: "active", ...goalData } });

    // Behold fullførte og koblede; fjern kommende ikke-fullførte (fra og med i dag)
    const del = await tx.plannedSession.deleteMany({
      where: { userId: user.id, status: { not: "completed" }, workoutId: null, date: { gte: noonUtc(L.todayN) } },
    });

    // Nye uker nummereres slik at de fortsetter etter beholdt historikk (unngår kollisjon i visning)
    const kept = await tx.plannedSession.findMany({ where: { userId: user.id }, select: { week: true } });
    const weekOffset = kept.length ? Math.max(...kept.map((k) => k.week)) : 0;

    let count = 0;
    let raceSaved = false;
    const last = weeks[weeks.length - 1];
    for (const w of weeks) {
      for (const s of w.sessions) {
        const isRace = s.type === "race";
        if (isRace && raceSaved) continue; // løpet lagres én gang, på løpsdagen
        const dayN = isRace ? L.raceN : aiSessionDay(L, offsets, w.week, s.slot);
        // Ingen økter før i dag, og ingen på eller etter løpsdagen (feil 4)
        if (!aiKeepSession(L, dayN, s.type)) continue;
        await tx.plannedSession.create({
          data: {
            userId: user.id,
            week: (isRace ? L.weeks : w.week) + weekOffset,
            phase: w.phase,
            phaseName: w.phaseName,
            type: s.type,
            slot: s.slot,
            title: s.title,
            description: s.description,
            targetZone: s.targetZone ?? null,
            targetPaceMinSec: s.paceMinSec ?? null,
            targetPaceMaxSec: s.paceMaxSec ?? null,
            plannedDistanceKm: isRace ? opts.raceDistanceKm : s.distanceKm ?? null,
            date: noonUtc(dayN),
            status: "planned",
            goalId: goal.id,
            origin: "ai",
          },
        });
        if (isRace) raceSaved = true;
        count++;
      }
    }
    // Mangler løpet i forslaget, legges det inn likevel – ellers har målet ingen løpsdag å koble turen til.
    if (!raceSaved) {
      await tx.plannedSession.create({
        data: {
          userId: user.id,
          week: L.weeks + weekOffset,
          phase: last.phase,
          phaseName: last.phaseName,
          type: "race",
          slot: offsets.length,
          title: `🏁 ${opts.raceName}`,
          description: `${opts.raceDistanceKm} km. Åpne kontrollert, og øk på slutten.`,
          plannedDistanceKm: opts.raceDistanceKm,
          date: raceDate,
          status: "planned",
          goalId: goal.id,
          origin: "ai",
        },
      });
      count++;
    }
    return { created: count, removed: del.count };
  });

  // De gamle feltene på brukeren holdes i takt (eldre kode og eksport leser dem)
  let answers: Record<string, unknown> = {};
  try {
    answers = user.onboardingAnswersJson ? JSON.parse(user.onboardingAnswersJson) : {};
  } catch {
    answers = {};
  }
  answers.raceName = opts.raceName;
  answers.raceDate = opts.raceDate;
  answers.raceDistanceKm = opts.raceDistanceKm;
  await prisma.user.update({
    where: { id: user.id },
    data: { raceName: opts.raceName, raceDate, onboardingAnswersJson: JSON.stringify(answers) },
  });

  return { created, removed };
}
