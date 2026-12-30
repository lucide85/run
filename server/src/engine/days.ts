/**
 * Dagregning for planmotoren. Alt regnes i hele kalenderdager (dagnummer =
 * antall dager siden 1970-01-01), så motoren er uavhengig av klokkeslett,
 * tidssoner og sommertid. Konvertering til/fra appens datokonvensjon
 * (kl. 12 UTC på den norske kalenderdagen) skjer i tjenestelaget.
 */

export const DAY_MS = 86_400_000;

export const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const WEEKDAY_NO = ["mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag", "søndag"];

/** «YYYY-MM-DD» (eller en ISO-tid som starter slik) → dagnummer. */
export function dayNum(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** Dagnummer → «YYYY-MM-DD». */
export function isoDay(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** Ukedag der 0 = mandag … 6 = søndag. (1970-01-01 var en torsdag.) */
export function weekdayIdx(n: number): number {
  return (((n + 3) % 7) + 7) % 7;
}

/** Mandagen i uka dagen ligger i. */
export function mondayOf(n: number): number {
  return n - weekdayIdx(n);
}

/** Sorterte, unike ukedags-offsets (0 = mandag) for valgte treningsdager. Tom/ugyldig → tir/tor/søn. */
export function dayOffsets(days: readonly string[] | null | undefined): number[] {
  const set = new Set<number>();
  for (const d of days ?? []) {
    const i = (WEEKDAYS as readonly string[]).indexOf(d);
    if (i >= 0) set.add(i);
  }
  if (set.size === 0) return [1, 3, 6];
  return [...set].sort((a, b) => a - b);
}

/** Dagnummer → Date kl. 12:00 UTC (appens lagringskonvensjon for plandatoer). */
export function noonUtc(n: number): Date {
  return new Date(n * DAY_MS + 12 * 3_600_000);
}

/** «3. aug.»-aktig kort dato på norsk, uten avhengighet til Intl-oppsett. */
const MONTHS_NO = ["jan.", "feb.", "mars", "apr.", "mai", "juni", "juli", "aug.", "sep.", "okt.", "nov.", "des."];
export function shortDateNo(n: number): string {
  const d = new Date(n * DAY_MS);
  return `${d.getUTCDate()}. ${MONTHS_NO[d.getUTCMonth()]}`;
}
