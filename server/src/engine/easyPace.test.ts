import test from "node:test";
import assert from "node:assert/strict";
import { easyPaceOfRun, easyPaceTrend, easyZone, testDistanceKm, type StreamSample } from "./easyPace.js";

// Tempo ved rolig puls: makspuls 195 og hvilepuls 50 gir rolig sone 137–152 og referansepuls 144.
const zone = easyZone(195, 50);

/** En jevn tur: fast tempo og puls, ett punkt hvert 10. sekund. */
function run(minutes: number, paceSec: number, hr: number | ((sec: number) => number), extra: (p: Required<StreamSample>, sec: number) => void = () => {}): StreamSample[] {
  const out: Required<StreamSample>[] = [];
  let km = 0;
  for (let sec = 0; sec <= minutes * 60; sec += 10) {
    const p = { t: sec, hr: typeof hr === "function" ? hr(sec) : hr, distanceKm: Math.round(km * 10000) / 10000 };
    extra(p, sec);
    out.push(p);
    km += 10 / paceSec;
  }
  return out;
}

test("sonen: rolig sone og referansepuls følger makspuls og hvilepuls", () => {
  assert.deepEqual(zone, { min: 137, max: 152, ref: 144, restHr: 50 });
});

test("jevn tur på referansepulsen gir tempoet som ble løpt", () => {
  const r = easyPaceOfRun(run(40, 420, 144), zone);
  assert.ok(r);
  assert.ok(Math.abs(r.paceSec - 420) <= 1, `fikk ${r.paceSec}`);
  // De ti første minuttene teller ikke
  assert.equal(r.zoneSec, 30 * 60);
});

test("samme fart på lavere puls er bedre: tempoet regnes om til referansepulsen", () => {
  const low = easyPaceOfRun(run(40, 420, 139), zone)!;
  const high = easyPaceOfRun(run(40, 420, 150), zone)!;
  assert.ok(low.paceSec < 420 && high.paceSec > 420, `${low.paceSec} / ${high.paceSec}`);
  // 420 × (139 − 50) / (144 − 50) ≈ 398
  assert.ok(Math.abs(low.paceSec - 398) <= 2, `fikk ${low.paceSec}`);
});

test("for lite tid i rolig sone gir ikke noe punkt", () => {
  assert.equal(easyPaceOfRun(run(18, 420, 144), zone), null, "bare åtte minutter etter oppvarmingen");
  assert.equal(easyPaceOfRun(run(40, 420, 165), zone), null, "pulsen ligger over sonen hele turen");
  assert.equal(easyPaceOfRun(run(40, 420, 144).map(({ t, distanceKm }) => ({ t, distanceKm })), zone), null, "ingen puls");
  assert.equal(easyPaceOfRun([], zone), null);
});

test("stopp og pulstopper flytter ikke tallet", () => {
  // Tre minutter stillestående midt i turen, og fem minutter med høy puls i en bakke
  let paused = 0;
  const withStop = run(45, 420, (sec) => (sec >= 1500 && sec < 1800 ? 168 : 144), (p, sec) => {
    if (sec >= 1200 && sec < 1380) paused += 10 / 420;
    p.distanceKm = Math.round((p.distanceKm - paused) * 10000) / 10000;
  });
  const r = easyPaceOfRun(withStop, zone)!;
  assert.ok(Math.abs(r.paceSec - 420) <= 2, `fikk ${r.paceSec}`);
});

test("trenden er medianen av de sju siste turene, og venter til det er tre", () => {
  const paces = [440, 430, 450, 420, 425, 415, 410, 405, 400];
  const pts = paces.map((paceSec, i) => ({ day: 1000 + i * 3, paceSec }));
  const trend = easyPaceTrend(pts);
  assert.deepEqual(trend.slice(0, 3), [null, null, 440]);
  // De sju siste: 450 420 425 415 410 405 400 → median 415
  assert.equal(trend[8], 415);
});

test("trenden blander ikke inn turer fra før en lang pause", () => {
  const pts = [
    { day: 1000, paceSec: 400 },
    { day: 1003, paceSec: 402 },
    { day: 1006, paceSec: 398 },
    // tre måneder uten løping
    { day: 1100, paceSec: 450 },
    { day: 1103, paceSec: 446 },
    { day: 1106, paceSec: 448 },
  ];
  assert.deepEqual(easyPaceTrend(pts), [null, null, 400, null, null, 448]);
});

test("testdistansen leses fra navnet – planlagt distanse har med oppvarming og nedjogg", () => {
  assert.equal(testDistanceKm("5 km-test", 7), 5);
  assert.equal(testDistanceKm("3 km-test", 5), 3);
  assert.equal(testDistanceKm("Mailøpet", 10), 10);
  assert.equal(testDistanceKm("Test", null), null);
});
