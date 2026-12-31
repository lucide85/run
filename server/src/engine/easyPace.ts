/**
 * «Tempo ved rolig puls» – tallet som viser om du blir bedre.
 *
 * Blir formen bedre, løper du fortere på samme puls. Derfor måles hver rolige
 * tur slik: farten i de delene av turen der pulsen ligger i rolig sone
 * (sone 2), regnet om til én fast referansepuls midt i sonen. Tallet trenger
 * ingen maksinnsats og får et nytt punkt for hver rolige tur.
 *
 * Ren logikk uten database, så reglene kan testes direkte.
 */

export interface StreamSample {
  t?: number | null;
  hr?: number | null;
  distanceKm?: number | null;
}

export interface EasyZone {
  /** Rolig sone (sone 2), slag i minuttet. */
  min: number;
  max: number;
  /** Referansepulsen farten regnes om til – midt i sonen. */
  ref: number;
  restHr: number;
}

/** De første minuttene teller ikke: pulsen henger etter farten i starten. */
export const WARMUP_SEC = 600;
/** Så mye av turen må ligge i rolig sone før den gir et punkt. */
export const MIN_ZONE_SEC = 600;
/** Trenden er medianen av de siste turene … */
export const TREND_RUNS = 7;
/** … som ikke er eldre enn dette (dager), så en lang pause ikke blandes inn. */
export const TREND_DAYS = 56;
/** Trenden vises først når den bygger på minst så mange turer. */
export const TREND_MIN_RUNS = 3;

/** Opphold i strømmen lengre enn dette er en pause, ikke løping. */
const MAX_GAP_SEC = 60;
/** Tempo utenfor dette (sek/km) er GPS-støy eller gåing/stopp. */
const FASTEST_SEC = 150;
const SLOWEST_SEC = 900;

/** Rolig sone og referansepuls ut fra makspuls og hvilepuls (samme soner som ellers i appen). */
export function easyZone(maxHr: number, restHr: number): EasyZone {
  const hrr = maxHr - restHr;
  return {
    min: Math.round(restHr + 0.6 * hrr),
    max: Math.round(restHr + 0.7 * hrr),
    ref: Math.round(restHr + 0.65 * hrr),
    restHr,
  };
}

/** Median av vektede verdier (vekten er sekunder). */
function weightedMedian(items: { v: number; w: number }[]): number {
  const sorted = [...items].sort((a, b) => a.v - b.v);
  const half = sorted.reduce((s, i) => s + i.w, 0) / 2;
  let acc = 0;
  for (const i of sorted) {
    acc += i.w;
    if (acc >= half) return i.v;
  }
  return sorted[sorted.length - 1].v;
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Tempo ved rolig puls for én tur, eller null når turen ikke kan måles
 * (ingen puls, for kort, eller for lite tid i rolig sone).
 *
 * Pulsen over hvilepuls stiger omtrent i takt med farten. Farten i hvert
 * stykke regnes derfor om til referansepulsen: fart × (ref − hvile) / (puls − hvile).
 * Medianen av stykkene (vektet med tid) tåler stopp, kryss og GPS-hopp.
 */
export function easyPaceOfRun(streams: StreamSample[], zone: EasyZone): { paceSec: number; zoneSec: number } | null {
  const pts = streams.filter(
    (p): p is { t: number; hr: number; distanceKm: number } =>
      typeof p?.t === "number" && typeof p.hr === "number" && typeof p.distanceKm === "number"
  );
  if (pts.length < 3) return null;
  const t0 = pts[0].t;
  const parts: { v: number; w: number }[] = [];
  let zoneSec = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (a.t - t0 < WARMUP_SEC) continue;
    const dt = b.t - a.t;
    const dKm = b.distanceKm - a.distanceKm;
    if (dt <= 0 || dt > MAX_GAP_SEC || dKm <= 0) continue;
    const hr = (a.hr + b.hr) / 2;
    if (hr < zone.min || hr > zone.max) continue;
    const pace = dt / dKm;
    if (pace < FASTEST_SEC || pace > SLOWEST_SEC) continue;
    const speedAtRef = (dKm / dt) * ((zone.ref - zone.restHr) / (hr - zone.restHr));
    parts.push({ v: speedAtRef, w: dt });
    zoneSec += dt;
  }
  if (zoneSec < MIN_ZONE_SEC) return null;
  return { paceSec: Math.round(1 / weightedMedian(parts)), zoneSec: Math.round(zoneSec) };
}

/**
 * Trenden for hvert punkt: medianen av de (inntil) sju siste turene, og bare
 * turer fra de siste åtte ukene. Null til det er nok turer å bygge på.
 * `points` må være sortert eldst først; `day` er et dagnummer.
 */
export function easyPaceTrend(points: { day: number; paceSec: number }[]): (number | null)[] {
  return points.map((p, i) => {
    const recent = points
      .slice(Math.max(0, i - TREND_RUNS + 1), i + 1)
      .filter((q) => p.day - q.day <= TREND_DAYS)
      .map((q) => q.paceSec);
    return recent.length >= TREND_MIN_RUNS ? Math.round(median(recent)) : null;
  });
}

/**
 * Distansen i en test. Planen lagrer testøkta med oppvarming og nedjogg
 * (5 km-test = 7 km planlagt), så distansen leses fra navnet når den står der.
 */
export function testDistanceKm(title: string, plannedDistanceKm: number | null): number | null {
  const m = title.match(/^(\d+(?:[.,]\d+)?) km-test$/);
  return m ? Number(m[1].replace(",", ".")) : plannedDistanceKm;
}
