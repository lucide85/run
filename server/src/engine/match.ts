/**
 * Kobling mellom en gjennomført tur og en planlagt økt – ren logikk uten
 * database, så reglene kan testes direkte.
 */

/** Er aktiviteten en løpetur? Sykkel, ski og styrke skal ikke kobles til løpeøkter. */
export function isRunningSport(sport?: string | null, rawType?: string | null): boolean {
  const s = `${sport ?? ""} ${rawType ?? ""}`.trim().toLowerCase();
  if (!s) return true; // ukjent type (eldre import) – ikke steng den ute
  return s.includes("run") || s.includes("løp");
}

export interface MatchCandidate {
  id: number;
  /** Dagnummer (norsk kalenderdag) for den planlagte økten. */
  dayN: number;
  type: string;
  plannedDistanceKm: number | null;
  /** Løpsdag eller delmål: ligger fast på datoen sin. */
  fixedDate: boolean;
}

/**
 * Ranger kandidatene for en tur løpt på dag `workoutDayN`.
 *  - Vanlige økter: innen ±2 dager; samme dag først, så best distanse.
 *  - Løpsdag/delmål: bare samme dag, og bare når turen er minst 80 % av
 *    distansen (oppvarmingsjoggen før løpet skal ikke ta løpet). En slik
 *    treff går foran alt annet.
 */
export function rankMatches(cands: MatchCandidate[], workoutDayN: number, distanceKm: number | null): MatchCandidate[] {
  const diff = (c: MatchCandidate) => Math.abs(c.dayN - workoutDayN);
  const distDiff = (c: MatchCandidate) =>
    c.plannedDistanceKm != null && distanceKm != null ? Math.abs(c.plannedDistanceKm - distanceKm) : Number.POSITIVE_INFINITY;
  const ok = cands.filter((c) => {
    if (c.fixedDate) {
      if (diff(c) !== 0) return false;
      if (c.plannedDistanceKm != null && distanceKm != null && distanceKm < 0.8 * c.plannedDistanceKm) return false;
      return true;
    }
    return diff(c) <= 2;
  });
  return ok.sort((a, b) => {
    if (a.fixedDate !== b.fixedDate) return a.fixedDate ? -1 : 1;
    const dd = diff(a) - diff(b);
    if (dd !== 0) return dd;
    return distDiff(a) - distDiff(b);
  });
}
