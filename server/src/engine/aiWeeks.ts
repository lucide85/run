/**
 * Ukeoppsett for AI-genererte planer (Program → «Bygg om»).
 *
 * Feilen dette retter: antall uker ble talt fra I DAG, mens dagene ble lagt
 * ut fra MANDAG i inneværende uke. Da kunne siste uke havne én uke for tidlig
 * (ingen økter før løpet) eller én uke for sent (hard økt dagen etter løpet).
 * Her telles ukene fra mandag til mandag, så siste uke alltid er løpsuka.
 */
import { dayNum, mondayOf } from "./days.js";

export interface AiWeekLayout {
  /** Dagnummer for mandag i uke 1 (inneværende uke). */
  startMonday: number;
  /** Antall uker til og med løpsuka. */
  weeks: number;
  todayN: number;
  raceN: number;
}

export function aiWeekLayout(todayIso: string, raceIso: string): AiWeekLayout {
  const todayN = dayNum(todayIso);
  const raceN = dayNum(raceIso);
  const startMonday = mondayOf(todayN);
  const weeks = Math.max(1, Math.round((mondayOf(raceN) - startMonday) / 7) + 1);
  return { startMonday, weeks, todayN, raceN };
}

/** Dagnummer for en økt i uke `week` (1-basert) på plass `slot` (1-basert) blant treningsdagene. */
export function aiSessionDay(layout: AiWeekLayout, offsets: number[], week: number, slot: number): number {
  const off = offsets[(slot - 1) % offsets.length] ?? (slot - 1) * 2;
  return layout.startMonday + (week - 1) * 7 + off;
}

/**
 * Skal økten lagres? Løpet ligger alltid på løpsdagen. Andre økter droppes
 * når de havner før i dag, eller på/etter løpsdagen.
 */
export function aiKeepSession(layout: AiWeekLayout, dayN: number, type: string): boolean {
  if (type === "race") return true;
  return dayN >= layout.todayN && dayN < layout.raceN;
}
