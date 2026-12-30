/**
 * Tester for planmotoren. Kjøres uten database og uten API-nøkkel:
 *   npm test
 *
 * Datoene i testene (bl.a. «10 km 4. august 2027») er bare testdata.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dayNum, isoDay, mondayOf, weekdayIdx, WEEKDAYS } from "./days.js";
import { generatePlan, lightBeforeTaper, weekRoles, DETAIL_WEEKS } from "./plan.js";
import { checkPlan, checkCeiling, isHardSession, ceilingKm, toDayRuns, restartFloor } from "./limits.js";
import { aiWeekLayout, aiSessionDay, aiKeepSession } from "./aiWeeks.js";
import { isRunningSport, rankMatches } from "./match.js";
import type { EngineGoal, EngineInput, EnginePlan, EngineRun } from "./types.js";

const ZONES = [
  { zone: 1, min: 123, max: 137 },
  { zone: 2, min: 137, max: 152 },
  { zone: 3, min: 152, max: 166 },
  { zone: 4, min: 166, max: 181 },
  { zone: 5, min: 181, max: 195 },
];
const DEFAULT: EngineGoal = { id: 1, kind: "default", title: "Bli en bedre løper", priority: "main", status: "active" };
const TUE_THU_SUN = ["Tue", "Thu", "Sun"];

/** Jevn trening tir/tor/søn i `weeks` uker før `today`, med langtur på `longKm`. */
function steadyHistory(today: string, weeks: number, longKm: number): EngineRun[] {
  const out: EngineRun[] = [];
  const t = dayNum(today);
  const mon = mondayOf(t);
  for (let w = 1; w <= weeks; w++) {
    const m = mon - 7 * w;
    out.push({ date: isoDay(m + 1), distanceKm: Math.round(longKm * 0.6 * 2) / 2 });
    out.push({ date: isoDay(m + 3), distanceKm: Math.round(longKm * 0.7 * 2) / 2, hard: true });
    out.push({ date: isoDay(m + 6), distanceKm: longKm, hard: true });
  }
  return out.filter((r) => dayNum(r.date) < t);
}

function dateGoal(id: number, date: string, km = 10, extra: Partial<EngineGoal> = {}): EngineGoal {
  return { id, kind: "date", title: `${km} km ${date}`, date, distanceKm: km, priority: "main", status: "active", ...extra };
}

function plan(over: Partial<EngineInput> & { today: string }): { plan: EnginePlan; input: EngineInput } {
  const input: EngineInput = {
    trainingDays: TUE_THU_SUN,
    goals: [DEFAULT],
    history: [],
    zones: ZONES,
    weeks: 12,
    ...over,
  };
  return { plan: generatePlan(input), input };
}

function assertLimits(p: EnginePlan, input: EngineInput, label: string) {
  const v = checkPlan(p, {
    history: input.history,
    goals: input.goals,
    planStart: input.startDate ?? input.today,
    weeksSinceLight: input.weeksSinceLight ?? 0,
  });
  assert.deepEqual(v, [], `${label}: ${v.map((x) => `[${x.rule}] ${x.date ?? ""} ${x.message}`).join(" | ")}`);
}

// ───────────────────────── Dagregning ─────────────────────────

test("dagregning: ukedager og mandager stemmer", () => {
  assert.equal(WEEKDAYS[weekdayIdx(dayNum("2026-12-30"))], "Wed");
  assert.equal(WEEKDAYS[weekdayIdx(dayNum("2027-08-04"))], "Wed");
  assert.equal(isoDay(mondayOf(dayNum("2027-08-04"))), "2027-08-02");
  assert.equal(isoDay(mondayOf(dayNum("2027-01-03"))), "2026-12-28"); // søndag → mandagen før
  assert.equal(isoDay(dayNum("2028-02-29") + 1), "2028-03-01");
});

// ───────────────────────── Stående mål ─────────────────────────

test("uten mål: planen fortsetter uke etter uke", () => {
  const { plan: p, input } = plan({ today: "2026-12-30", weeks: 60, history: steadyHistory("2026-12-30", 6, 6) });
  assert.equal(p.weeks.length, 60);
  // Hver hele uke har en økt på hver treningsdag
  for (const w of p.weeks.slice(1)) {
    assert.equal(w.sessions.length, 3, `uke ${w.monday} har ${w.sessions.length} økter`);
    assert.deepEqual(
      w.sessions.map((s) => WEEKDAYS[weekdayIdx(dayNum(s.date))]),
      ["Tue", "Thu", "Sun"]
    );
    assert.equal(w.phaseKey, "default");
  }
  assert.equal(p.steering.kind, "default");
  assertLimits(p, input, "stående mål, 60 uker");
});

test("uten mål: tre uker som bygger, én lettere", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 16, history: steadyHistory("2027-01-04", 6, 6) });
  const pattern = p.weeks.map((w) => (w.light ? "L" : "N")).join("");
  assert.equal(pattern, "NNNLNNNLNNNLNNNL");
});

test("uten mål og uten historikk: starter forsiktig og vokser", () => {
  const { plan: p, input } = plan({ today: "2026-12-30", weeks: 30 });
  const first = p.sessions[0];
  assert.ok(first.distanceKm <= 3, `første økt er ${first.distanceKm} km`);
  const longs = p.sessions.filter((s) => s.type === "long" && !s.light).map((s) => s.distanceKm);
  assert.ok(longs[longs.length - 1] > longs[0] * 2, `langturen vokser: ${longs[0]} → ${longs[longs.length - 1]}`);
  assertLimits(p, input, "ingen historikk");
});

test("test omtrent hver åttende uke, i en lett uke", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 40, history: steadyHistory("2027-01-04", 8, 10) });
  const tests = p.sessions.filter((s) => s.type === "test");
  assert.ok(tests.length >= 4, `fant ${tests.length} tester`);
  for (const t of tests) assert.equal(t.light, true);
  for (let i = 1; i < tests.length; i++) {
    const gap = (dayNum(tests[i].date) - dayNum(tests[i - 1].date)) / 7;
    assert.equal(gap, 8);
  }
});

test("samme inndata gir samme plan", () => {
  const a = plan({ today: "2026-12-30", weeks: 30, goals: [DEFAULT, dateGoal(2, "2027-08-04")], history: steadyHistory("2026-12-30", 6, 7) });
  const b = plan({ today: "2026-12-30", weeks: 30, goals: [DEFAULT, dateGoal(2, "2027-08-04")], history: steadyHistory("2026-12-30", 6, 7) });
  assert.deepEqual(a.plan, b.plan);
});

// ───────────────────────── Datomål ─────────────────────────

test("datomål: teller bakover – bygging, spissing, nedtrapping, løp, restitusjon", () => {
  const goal = dateGoal(2, "2027-08-04");
  const { plan: p, input } = plan({ today: "2026-12-30", weeks: 36, goals: [DEFAULT, goal], history: steadyHistory("2026-12-30", 6, 7) });
  const keys = p.spans.map((s) => s.phaseKey);
  assert.deepEqual(keys, ["build", "sharpen", "taper", "race", "recovery"]);
  const byKey = Object.fromEntries(p.spans.map((s) => [s.phaseKey, s]));
  assert.equal((dayNum(byKey.build.to) - dayNum(byKey.build.from) + 1) / 7, 8);
  assert.equal((dayNum(byKey.sharpen.to) - dayNum(byKey.sharpen.from) + 1) / 7, 7);
  const taperDays = dayNum(byKey.taper.to) - dayNum(byKey.taper.from) + 1;
  assert.ok(taperDays >= 8 && taperDays <= 14, `nedtrapping ${taperDays} dager`);
  assert.equal(byKey.race.from, "2027-08-04");
  // Før byggingen starter er det det stående målet som styrer
  assert.equal(p.steering.kind, "default");
  assert.equal(p.weeks[0].phaseKey, "default");
  const races = p.sessions.filter((s) => s.type === "race");
  assert.equal(races.length, 1);
  assert.equal(races[0].date, "2027-08-04");
  assert.equal(races[0].distanceKm, 10);
  assertLimits(p, input, "datomål lang tid");
});

test("datomål på hver ukedag: ingen økt for målet etter måldagen, ingen hull før", () => {
  // Uka 2.–8. august 2027: mandag til søndag
  for (let d = 2; d <= 8; d++) {
    const date = `2027-08-0${d}`;
    for (const today of ["2026-12-30", "2027-01-04", "2027-06-17", "2027-07-20"]) {
      const goal = dateGoal(2, date);
      const { plan: p, input } = plan({ today, weeks: 40, goals: [DEFAULT, goal], history: steadyHistory(today, 6, 8) });
      const D = dayNum(date);
      const label = `mål ${date}, laget ${today}`;

      // Løpet ligger på dagen, nøyaktig én gang
      const races = p.sessions.filter((s) => s.type === "race");
      assert.equal(races.length, 1, label);
      assert.equal(races[0].date, date, label);

      // Ingen bygging/spissing/nedtrapping etter måldagen, og ingen hard økt i restitusjonen
      for (const s of p.sessions) {
        const n = dayNum(s.date);
        if (s.goalId === 2 && n > D) assert.equal(s.phaseKey, "recovery", `${label}: ${s.title} ${s.date}`);
        if (n > D && n <= D + 7) assert.equal(s.hard, false, `${label}: hard økt ${s.date} rett etter løpet`);
      }
      // Dagen etter løpet er hviledag
      assert.ok(!p.sessions.some((s) => dayNum(s.date) === D + 1), `${label}: økt dagen etter løpet`);

      // Ingen hull: hver treningsdag de siste tre ukene før løpet har en økt
      const start = Math.max(dayNum(today), D - 21);
      for (let n = start; n < D; n++) {
        if (!["Tue", "Thu", "Sun"].includes(WEEKDAYS[weekdayIdx(n)])) continue;
        assert.ok(p.sessions.some((s) => dayNum(s.date) === n), `${label}: mangler økt ${isoDay(n)}`);
      }
      // Dagen før løpet er aldri hard
      assert.ok(!p.sessions.some((s) => dayNum(s.date) === D - 1 && s.hard), `${label}: hard økt dagen før løpet`);
      assertLimits(p, input, label);
    }
  }
});

test("de fire grensene holder for kort, normal og lang tid til målet", () => {
  const today = "2027-01-04";
  const cases: [string, string, number][] = [
    ["kort (3 uker)", "2027-01-24", 10],
    ["kort (9 dager)", "2027-01-13", 5],
    ["normal (12 uker)", "2027-03-28", 10],
    ["lang (31 uker)", "2027-08-04", 10],
    ["halvmaraton (20 uker)", "2027-05-22", 21.1],
    ["maraton (40 uker)", "2027-10-10", 42.2],
  ];
  for (const [label, date, km] of cases) {
    for (const hist of [[], steadyHistory(today, 6, 5), steadyHistory(today, 8, 12)]) {
      for (const days of [TUE_THU_SUN, ["Sat", "Sun"], ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], ["Wed"], ["Mon", "Wed", "Fri", "Sat"]]) {
        const { plan: p, input } = plan({ today, weeks: 48, goals: [DEFAULT, dateGoal(2, date, km)], history: hist, trainingDays: days });
        assertLimits(p, input, `${label}, ${hist.length} turer, ${days.join("/")}`);
      }
    }
  }
});

test("nedtrapping: kutter 41–60 % og beholder farten", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 20, goals: [DEFAULT, dateGoal(2, "2027-03-28")], history: steadyHistory("2027-01-04", 8, 10) });
  const taper = p.sessions.filter((s) => s.phaseKey === "taper");
  assert.ok(taper.length >= 3, `fant ${taper.length} nedtrappingsøkter`);
  for (const s of taper) {
    assert.ok(s.cutPct! >= 41 && s.cutPct! <= 60, `${s.title}: ${s.cutPct} %`);
  }
  assert.ok(taper.some((s) => s.type === "quality"), "nedtrappingen har en kvalitetsøkt i konkurransefart");
  // Uka før er ikke lett – tre gode uker rett før nedtrappingen
  const taperStart = dayNum(p.spans.find((s) => s.phaseKey === "taper")!.from);
  const before = p.weeks.filter((w) => dayNum(w.monday) + 6 < taperStart).slice(-3);
  assert.deepEqual(before.map((w) => w.light), [false, false, false]);
});

test("kort tid: byggingen kortes først, så spissingen – og brukeren får beskjed", () => {
  const today = "2027-01-04";
  const tenWeeks = plan({ today, weeks: 16, goals: [DEFAULT, dateGoal(2, "2027-03-21")], history: steadyHistory(today, 6, 8) }).plan;
  const span = (p: EnginePlan, k: string) => p.spans.find((s) => s.phaseKey === k);
  const weeksOf = (p: EnginePlan, k: string) => {
    const s = span(p, k);
    return s ? (dayNum(s.to) - dayNum(s.from) + 1) / 7 : 0;
  };
  assert.equal(weeksOf(tenWeeks, "sharpen"), 7);
  assert.ok(weeksOf(tenWeeks, "build") > 0 && weeksOf(tenWeeks, "build") < 8);
  assert.equal(tenWeeks.steering.goalId, 2, "med kort tid styrer målet fra første dag");
  assert.ok(tenWeeks.warnings.some((w) => w.includes("kort tid")));

  const fourWeeks = plan({ today, weeks: 10, goals: [DEFAULT, dateGoal(2, "2027-02-07")], history: steadyHistory(today, 6, 8) }).plan;
  assert.equal(weeksOf(fourWeeks, "build"), 0);
  assert.ok(weeksOf(fourWeeks, "sharpen") > 0 && weeksOf(fourWeeks, "sharpen") < 7);
});

test("urealistisk mål gir et varsel", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 8, goals: [DEFAULT, dateGoal(2, "2027-02-07", 21.1)] });
  assert.ok(p.warnings.some((w) => w.includes("krevende")), p.warnings.join(" | "));
});

// ───────────────────────── Bytte mellom mål ─────────────────────────

test("å legge til et datomål endrer planen, å fjerne det gir tilbake grunntreningen", () => {
  const today = "2027-01-04";
  const hist = steadyHistory(today, 6, 8);
  const base = plan({ today, weeks: 16, history: hist }).plan;
  const withGoal = plan({ today, weeks: 16, history: hist, goals: [DEFAULT, dateGoal(2, "2027-03-28")] }).plan;
  const removed = plan({ today, weeks: 16, history: hist, goals: [DEFAULT, dateGoal(2, "2027-03-28", 10, { status: "cancelled" })] }).plan;
  assert.notDeepEqual(withGoal.sessions, base.sessions);
  assert.ok(withGoal.sessions.some((s) => s.type === "race"));
  assert.deepEqual(removed, base);
});

test("to mål: nærmeste hovedmål styrer, det neste tar over etterpå", () => {
  const today = "2027-01-04";
  const g1 = dateGoal(2, "2027-04-11", 10);
  const g2 = dateGoal(3, "2027-09-18", 21.1);
  const { plan: p, input } = plan({ today, weeks: 44, goals: [DEFAULT, g2, g1], history: steadyHistory(today, 6, 8) });
  const D1 = dayNum(g1.date!);
  const D2 = dayNum(g2.date!);
  assert.equal(p.steering.goalId, 2);
  for (const s of p.sessions) {
    const n = dayNum(s.date);
    if (s.goalId === 2) assert.ok(n <= D1 + 7, `økt for mål 1 etter restitusjonen: ${s.date}`);
    if (s.goalId === 3) assert.ok(n > D1 + 7 && n <= D2 + 10, `økt for mål 2 utenfor vinduet: ${s.date}`);
  }
  // Etter første mål: restitusjon, så bygging mot det neste
  const afterFirst = p.sessions.filter((s) => dayNum(s.date) > D1).map((s) => s.phaseKey);
  assert.equal(afterFirst[0], "recovery");
  assert.ok(afterFirst.includes("build") && afterFirst.includes("sharpen") && afterFirst.includes("taper"));
  assert.equal(p.sessions.filter((s) => s.type === "race").length, 2);
  assertLimits(p, input, "to mål");

  // Fjernes det første, styrer grunntreningen til det andre målet nærmer seg
  const only2 = plan({ today, weeks: 44, goals: [DEFAULT, g2], history: steadyHistory(today, 6, 8) }).plan;
  assert.equal(only2.steering.kind, "default");
  assert.equal(only2.sessions.filter((s) => s.type === "race").length, 1);
});

test("etter måldagen går planen videre av seg selv", () => {
  // Dagen etter et 10 km-løp: målet er passert (og markert ferdig)
  const goal = dateGoal(2, "2027-08-04", 10, { status: "done" });
  const hist: EngineRun[] = [...steadyHistory("2027-08-05", 6, 12), { date: "2027-08-04", distanceKm: 10, hard: true }];
  const { plan: p, input } = plan({ today: "2027-08-05", weeks: 12, goals: [DEFAULT, goal], history: hist });
  assert.equal(p.steering.phaseKey, "recovery");
  assert.ok(!p.sessions.some((s) => s.type === "race"));
  assert.ok(!p.sessions.some((s) => s.date === "2027-08-05"), "ingen økt dagen etter løpet");
  const firstWeek = p.sessions.filter((s) => dayNum(s.date) <= dayNum("2027-08-11"));
  assert.ok(firstWeek.length > 0 && firstWeek.every((s) => !s.hard && s.phaseKey === "recovery"));
  // Deretter grunntrening igjen
  const later = p.sessions.filter((s) => dayNum(s.date) > dayNum("2027-08-11"));
  assert.ok(later.length > 20 && later.every((s) => s.phaseKey === "default"));
  assertLimits(p, input, "etter måldagen");
});

test("delmål: blir en hard økt på datoen, uten nedtrapping", () => {
  const main = dateGoal(2, "2027-05-23", 10);
  const side = dateGoal(3, "2027-03-14", 5, { priority: "secondary", title: "Parkløp 5 km" });
  const { plan: p, input } = plan({ today: "2027-01-04", weeks: 24, goals: [DEFAULT, main, side], history: steadyHistory("2027-01-04", 6, 8) });
  const ev = p.sessions.find((s) => s.goalId === 3)!;
  assert.equal(ev.date, "2027-03-14");
  assert.equal(ev.type, "test");
  assert.equal(ev.title, "Parkløp 5 km");
  assert.equal(p.spans.filter((s) => s.phaseKey === "taper").length, 1);
  const n = dayNum(ev.date);
  assert.ok(!p.sessions.some((s) => s.hard && Math.abs(dayNum(s.date) - n) === 1), "hard økt ved siden av delmålet");
  assertLimits(p, input, "delmål");
});

test("delmål: kommer i stedet for ukas harde økt, ikke i tillegg", () => {
  // Tilfellet som ga en uke på 32–35 km: delmål på en lørdag, to uker etter hovedmålet.
  const today = "2026-12-30";
  const main = dateGoal(2, "2027-05-08", 10, { title: "Vårløpet" });
  const side = dateGoal(3, "2027-05-22", 10, { priority: "secondary", title: "Mailøpet" });
  const history = steadyHistory(today, 6, 10);
  const { plan: p, input } = plan({ today, weeks: 26, goals: [DEFAULT, main, side], history });
  const { plan: base } = plan({ today, weeks: 26, goals: [DEFAULT, main], history });
  const wk = p.weeks.find((w) => w.monday === "2027-05-17")!;
  const before = base.weeks.find((w) => w.monday === "2027-05-17")!;
  assert.ok(wk.km <= before.km, `uka med delmålet er ${wk.km} km, uten er den ${before.km} km`);
  assert.equal(wk.sessions.length, 3, "like mange turer som ellers");
  assert.deepEqual(
    wk.sessions.map((s) => s.type),
    ["easy", "test", "easy"]
  );
  assert.equal(wk.sessions.filter((s) => s.hard).length, 1, "delmålet er ukas eneste harde økt");
  // Ukene etterpå er ikke påvirket: langturen fortsetter der den var
  const after = p.weeks.find((w) => w.monday === "2027-05-31")!;
  assert.equal(after.km, base.weeks.find((w) => w.monday === "2027-05-31")!.km);
  assertLimits(p, input, "delmål etter hovedmål");
});

test("delmål: uka blir aldri større enn den ville vært – uansett dag, fase og treningsdager", () => {
  const today = "2027-01-04";
  const history = steadyHistory(today, 6, 10);
  const main = dateGoal(2, "2027-04-17", 10);
  const raceN = dayNum(main.date!);
  for (const trainingDays of [TUE_THU_SUN, ["Mon", "Wed", "Fri", "Sun"], ["Tue", "Sat"], ["Mon", "Tue", "Thu", "Sat", "Sun"]]) {
    for (const evKm of [5, 10]) {
      const { plan: base } = plan({ today, weeks: 22, trainingDays, goals: [DEFAULT, main], history });
      // Annenhver dag fra februar til mai dekker alle ukedager og alle faser
      for (let d = dayNum("2027-02-01"); d <= dayNum("2027-05-30"); d += 2) {
        if (Math.abs(d - raceN) <= 1) continue; // side om side med løpsdagen er brukerens eget valg
        const side = dateGoal(3, isoDay(d), evKm, { priority: "secondary", title: "Delmål" });
        const { plan: p, input } = plan({ today, weeks: 22, trainingDays, goals: [DEFAULT, main, side], history });
        const label = `${trainingDays.join("/")} ${evKm} km ${side.date}`;
        const wk = p.weeks.find((w) => w.monday === isoDay(mondayOf(d)))!;
        const was = base.weeks.find((w) => w.monday === wk.monday)!;
        assert.ok(wk.sessions.some((s) => s.goalId === 3 && s.type === "test" && s.date === side.date), `${label}: delmålet mangler`);
        assert.ok(!wk.sessions.some((s) => s.type === "quality" || (s.type === "test" && s.goalId !== 3)), `${label}: annen hard økt i samme uke`);
        assert.ok(wk.sessions.length <= was.sessions.length + 1, `${label}: ${wk.sessions.length} turer mot ${was.sessions.length}`);
        // Vanlige uker: innenfor det uka ville vært (2 km slingring for avrunding og 10 %-taket).
        // Lette uker, nedtrapping og restitusjon er allerede på et minimum; der kan delmålet legge litt på.
        const soft = wk.light || was.sessions.some((s) => s.phaseKey === "taper" || s.phaseKey === "recovery");
        const room = soft ? evKm : 2;
        assert.ok(wk.km <= was.km + room + 1e-9, `${label}: ${wk.km} km mot ${was.km} km uten delmålet`);
        assertLimits(p, input, label);
      }
    }
  }
});

test("to hovedmål tett på hverandre gir beskjed om å velge", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 24, goals: [DEFAULT, dateGoal(2, "2027-05-02"), dateGoal(3, "2027-05-16")], history: steadyHistory("2027-01-04", 6, 8) });
  assert.ok(p.warnings.some((w) => w.includes("ligger tett")), p.warnings.join(" | "));
});

// ───────────────────────── Andre måltyper ─────────────────────────

test("tidsmål: flere kvalitetsøkter og tester oftere", () => {
  const today = "2027-01-04";
  const hist = steadyHistory(today, 8, 10);
  const base = plan({ today, weeks: 24, history: hist }).plan;
  const timeGoal: EngineGoal = { id: 5, kind: "time", title: "5 km under 25:00", distanceKm: 5, targetTimeSec: 1500, priority: "main", status: "active" };
  const { plan: p, input } = plan({ today, weeks: 24, history: hist, goals: [DEFAULT, timeGoal] });
  const count = (pl: EnginePlan, t: string) => pl.sessions.filter((s) => s.type === t).length;
  assert.ok(count(p, "quality") > count(base, "quality"), `${count(p, "quality")} vs ${count(base, "quality")}`);
  assert.ok(count(p, "test") > count(base, "test"));
  assertLimits(p, input, "tidsmål");
});

test("distansemål: langturen vokser trinn for trinn opp til distansen", () => {
  const today = "2027-01-04";
  const goal: EngineGoal = { id: 6, kind: "distance", title: "Løpe 15 km uten stopp", distanceKm: 15, priority: "main", status: "active" };
  const { plan: p, input } = plan({ today, weeks: 30, history: steadyHistory(today, 6, 8), goals: [DEFAULT, goal] });
  const longs = p.sessions.filter((s) => s.type === "long").map((s) => s.distanceKm);
  assert.equal(Math.max(...longs), 15);
  const base = plan({ today, weeks: 30, history: steadyHistory(today, 6, 8) }).plan;
  assert.equal(Math.max(...base.sessions.filter((s) => s.type === "long").map((s) => s.distanceKm)), 12);
  assertLimits(p, input, "distansemål");
});

test("vanemål: følges opp, men legger ikke til trening", () => {
  const today = "2027-01-04";
  const hist = steadyHistory(today, 6, 8);
  const habit: EngineGoal = { id: 7, kind: "habit", title: "Tre turer i uka til sommeren", priority: "main", status: "active" };
  assert.deepEqual(plan({ today, weeks: 20, history: hist, goals: [DEFAULT, habit] }).plan, plan({ today, weeks: 20, history: hist }).plan);
});

// ───────────────────────── Grensene hver for seg ─────────────────────────

test("10 %-taket: etter en uke syk følger planen det du faktisk har løpt", () => {
  const today = "2026-12-28";
  // Jevn trening opp til 11 km, så en uke uten løping og tre forsiktige turer
  const hist: EngineRun[] = [
    { date: "2026-11-01", distanceKm: 10, hard: true },
    { date: "2026-11-08", distanceKm: 10.5, hard: true },
    { date: "2026-11-15", distanceKm: 11, hard: true },
    { date: "2026-11-22", distanceKm: 7.5 },
    { date: "2026-12-13", distanceKm: 5 },
    { date: "2026-12-20", distanceKm: 6 },
    { date: "2026-12-27", distanceKm: 6.5 },
  ];
  const { plan: p, input } = plan({ today, weeks: 8, history: hist });
  const firstLong = p.sessions.find((s) => s.type === "long")!;
  assert.ok(firstLong.distanceKm <= 7.1, `første langtur ${firstLong.distanceKm} km`);
  assert.ok(firstLong.distanceKm >= 6.5);
  assert.deepEqual(checkCeiling(p, input.history, input.goals, today), []);
});

test("10 %-taket: kontrollen fanger en plan som bryter det", () => {
  const { plan: p, input } = plan({ today: "2027-01-04", weeks: 4, history: steadyHistory("2027-01-04", 6, 6) });
  const broken: EnginePlan = { ...p, sessions: p.sessions.map((s, i) => (i === 2 ? { ...s, distanceKm: 9 } : s)) };
  assert.ok(checkCeiling(broken, input.history, input.goals, "2027-01-04").length > 0);
});

test("10 %-taket og startgulvet", () => {
  const runs = toDayRuns([{ date: "2027-01-01", distanceKm: 8 }]);
  assert.equal(ceilingKm(runs, dayNum("2027-01-10"), 3), 8.8);
  assert.equal(ceilingKm(runs, dayNum("2027-02-10"), 3), 3); // utenfor 30 dager → gulvet
  assert.equal(restartFloor(runs, dayNum("2027-02-10")), 4); // halvparten av lengste siste 90 dager
  assert.equal(restartFloor([], dayNum("2027-02-10")), 3);
  assert.equal(restartFloor(toDayRuns([{ date: "2027-01-01", distanceKm: 20 }]), dayNum("2027-02-10")), 6);
});

test("aldri to harde dager på rad – også når treningsdagene ligger inntil hverandre", () => {
  for (const days of [["Sat", "Sun"], ["Sun", "Mon"], ["Fri", "Sat", "Sun"], ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]]) {
    const { plan: p } = plan({ today: "2027-01-04", weeks: 24, trainingDays: days, goals: [DEFAULT, dateGoal(2, "2027-04-17")], history: steadyHistory("2027-01-04", 8, 10) });
    const hard = new Set(p.sessions.filter((s) => s.hard).map((s) => dayNum(s.date)));
    for (const n of hard) assert.ok(!hard.has(n + 1), `${days.join("/")}: hard ${isoDay(n)} og ${isoDay(n + 1)}`);
  }
  // Hard tur i går → dagens kvalitetsøkt gjøres rolig, med forklaring
  const hist = [...steadyHistory("2027-01-07", 8, 10), { date: "2027-01-06", distanceKm: 10, hard: true }];
  const { plan: p } = plan({ today: "2027-01-07", weeks: 4, history: hist, weeksSinceLight: 1 });
  const todaySession = p.sessions.find((s) => s.date === "2027-01-07")!;
  assert.equal(todaySession.hard, false);
  assert.match(todaySession.limitNote ?? "", /to harde dager/);
});

test("ukeroller: langtur i helga, kvalitet lengst unna", () => {
  assert.deepEqual(weekRoles([1, 3, 6]), ["easy", "quality", "long"]);
  assert.deepEqual(weekRoles([5, 6]), ["easy", "long"]);
  assert.deepEqual(weekRoles([0, 6]), ["easy", "long"]);
  assert.deepEqual(weekRoles([2]), ["long"]);
  assert.deepEqual(weekRoles([0, 1, 3, 5]), ["easy", "quality", "easy", "long"]);
  assert.equal(isHardSession("long", 4, 10), false);
  assert.equal(isHardSession("long", 9, 10), true);
});

test("lette uker fram mot nedtrapping: aldri fire uker på rad, og tre gode uker til slutt", () => {
  for (let k0 = 1; k0 <= 30; k0++) {
    for (let c0 = 0; c0 <= 3; c0++) {
      let c = c0;
      const pattern: string[] = [];
      for (let k = k0; k >= 1; k--) {
        const light = lightBeforeTaper(k, c);
        pattern.push(light ? "L" : "N");
        c = light ? 0 : c + 1;
        assert.ok(c <= 3, `k0=${k0} c0=${c0}: ${pattern.join("")}`);
      }
      if (k0 >= 7) assert.equal(pattern.slice(-3).join(""), "NNN", `k0=${k0} c0=${c0}: ${pattern.join("")}`);
    }
  }
});

test("fire uker i detalj, resten er skisse", () => {
  const { plan: p } = plan({ today: "2027-01-04", weeks: 12 });
  assert.equal(p.weeks.filter((w) => w.detail).length, DETAIL_WEEKS);
  assert.ok(p.weeks.slice(DETAIL_WEEKS).every((w) => !w.detail));
});

test("rullering: en plan laget uke for uke blir lik en plan laget på én gang", () => {
  const today = "2027-01-04";
  const hist = steadyHistory(today, 6, 8);
  const goals = [DEFAULT, dateGoal(2, "2027-05-23")];
  const whole = plan({ today, weeks: 10, history: hist, goals, epochMonday: today }).plan;
  // Lag fire uker, og utvid så med én uke av gangen der de lagrede øktene regnes som gitt
  let stored = whole.sessions.filter((s) => dayNum(s.date) < dayNum(today) + 28);
  for (let w = 4; w < 10; w++) {
    const start = isoDay(dayNum(today) + 7 * w);
    let since = 0;
    for (let b = w - 1; b >= 0 && !whole.weeks[b].light; b--) since++;
    const ext = generatePlan({
      today,
      startDate: start,
      trainingDays: TUE_THU_SUN,
      goals,
      zones: ZONES,
      weeks: 1,
      epochMonday: today,
      weeksSinceLight: Math.min(3, since),
      history: [...hist, ...stored.map((s) => ({ date: s.date, distanceKm: s.distanceKm, hard: s.hard }))],
    });
    stored = [...stored, ...ext.sessions];
  }
  const strip = (s: (typeof stored)[number]) => `${s.date} ${s.type} ${s.distanceKm} ${s.light}`;
  assert.deepEqual(stored.map(strip), whole.sessions.map(strip));
});

// ───────────────────────── Feil 4: datoer i løpsuka (AI-plan) ─────────────────────────

test("AI-plan: siste uke er alltid løpsuka (handoff-eksempelet)", () => {
  const offsets = [1, 3, 6]; // tir, tor, søn
  const race = "2027-08-04"; // onsdag
  for (const today of ["2026-12-30", "2027-01-04", "2027-08-02", "2027-08-04"]) {
    const L = aiWeekLayout(today, race);
    const last = [1, 2, 3].map((slot) => aiSessionDay(L, offsets, L.weeks, slot));
    assert.equal(isoDay(mondayOf(last[0])), "2027-08-02", `laget ${today}`);
    const kept = last.filter((n) => aiKeepSession(L, n, "easy")).map(isoDay);
    // Tirsdag 3. august er med (unntatt når planen lages på selve løpsdagen); torsdag og søndag er etter løpet
    assert.deepEqual(kept, today === "2027-08-04" ? [] : ["2027-08-03"], `laget ${today}`);
    // Uka før er komplett: ingen hull mellom 29. juli og løpet
    if (L.weeks > 1) {
      const prev = [1, 2, 3].map((slot) => aiSessionDay(L, offsets, L.weeks - 1, slot)).filter((n) => aiKeepSession(L, n, "easy"));
      assert.deepEqual(prev.map(isoDay), ["2027-07-27", "2027-07-29", "2027-08-01"]);
    }
  }
  assert.equal(aiWeekLayout("2026-12-30", race).weeks, 32);
  assert.equal(aiWeekLayout("2027-01-04", race).weeks, 31);
});

test("AI-plan: løpsdato på hver ukedag gir aldri økter på eller etter løpsdagen", () => {
  for (let d = 2; d <= 8; d++) {
    const race = `2027-08-0${d}`;
    for (const today of ["2027-06-01", "2027-06-06", "2027-07-31"]) {
      const L = aiWeekLayout(today, race);
      for (let w = 1; w <= L.weeks; w++) {
        for (let slot = 1; slot <= 3; slot++) {
          const n = aiSessionDay(L, [1, 3, 6], w, slot);
          if (aiKeepSession(L, n, "easy")) assert.ok(n >= L.todayN && n < L.raceN);
        }
      }
      assert.ok(aiKeepSession(L, L.raceN, "race"));
    }
  }
});

// ───────────────────────── Feil 5: kobling av løpet ─────────────────────────

test("kobling: løpet kobles på løpsdagen, og bare løpeturer kobles", () => {
  const day = dayNum("2027-08-04");
  const cands = [
    { id: 1, dayN: day - 1, type: "easy", plannedDistanceKm: 3, fixedDate: false },
    { id: 2, dayN: day, type: "race", plannedDistanceKm: 10, fixedDate: true },
  ];
  assert.equal(rankMatches(cands, day, 10.05)[0].id, 2);
  // Oppvarmingen før løpet tar ikke løpet
  assert.equal(rankMatches(cands, day, 2.1)[0].id, 1);
  // Løpet kobles ikke til en tur dagen før eller etter
  assert.deepEqual(rankMatches([cands[1]], day + 1, 10), []);
  // Vanlige økter: samme dag foran nærmeste dag, så best distanse
  const normal = [
    { id: 3, dayN: day + 2, type: "long", plannedDistanceKm: 10, fixedDate: false },
    { id: 4, dayN: day, type: "easy", plannedDistanceKm: 5, fixedDate: false },
    { id: 5, dayN: day + 3, type: "easy", plannedDistanceKm: 5, fixedDate: false },
  ];
  assert.deepEqual(rankMatches(normal, day, 10).map((c) => c.id), [4, 3]);

  assert.equal(isRunningSport("running", "trail_running"), true);
  assert.equal(isRunningSport(null, "treadmill_running"), true);
  assert.equal(isRunningSport("cycling", "road_biking"), false);
  assert.equal(isRunningSport("training", "strength_training"), false);
  assert.equal(isRunningSport(null, null), true);
});
