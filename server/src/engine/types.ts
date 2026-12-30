import type { Weekday } from "./days.js";

export type SessionKind = "easy" | "quality" | "long" | "race" | "test";
export type GoalKind = "default" | "date" | "time" | "distance" | "habit";
export type PhaseKey = "default" | "build" | "sharpen" | "taper" | "race" | "recovery";

/** Et mål slik motoren ser det (ingen database-typer – motoren skal kunne testes alene). */
export interface EngineGoal {
  id: number;
  kind: GoalKind;
  title: string;
  /** Måldag, «YYYY-MM-DD» – kun datomål. */
  date?: string | null;
  distanceKm?: number | null;
  targetTimeSec?: number | null;
  priority: "main" | "secondary";
  status: "active" | "done" | "cancelled";
}

/** En tur som er løpt – eller en allerede lagret planlagt økt motoren skal regne som gitt. */
export interface EngineRun {
  date: string;
  distanceKm: number;
  /** Hard økt (kvalitet, test, løp eller ekte langtur)? Brukes av «aldri to harde dager på rad». */
  hard?: boolean;
}

export interface EngineZone {
  zone: number;
  min: number;
  max: number;
}

export interface EngineInput {
  /** Dagens dato (norsk kalenderdag), «YYYY-MM-DD». */
  today: string;
  /** Første dag det skal lages økter for. Standard = i dag. */
  startDate?: string;
  trainingDays: readonly Weekday[] | readonly string[];
  goals: EngineGoal[];
  /** Løpte turer (og ev. lagrede framtidige økter) – minst de siste 90 dagene. */
  history: EngineRun[];
  zones: EngineZone[];
  /** Typisk rolig tempo (sek/km) fra nylige turer. Uten: bare pulssone som mål. */
  easyPaceSec?: number | null;
  /** Anslått 10 km-tempo (sek/km), fra prognosen. */
  tenKPaceSec?: number | null;
  /** Hvor mange uker framover (fra uka startdagen ligger i). Standard 12. */
  weeks?: number;
  /** Mandag i programuke 1 – gir stabile ukenumre. Standard: første uke i planen. */
  epochMonday?: string | null;
  /** Antall uker på rad uten lett uke rett før første planuke (0–3). */
  weeksSinceLight?: number;
  /** Om inneværende (påbegynte) uke allerede er lagret som lett/ikke lett. */
  currentWeekLight?: boolean;
  /** Dato for siste gjennomførte test. */
  lastTestDate?: string | null;
}

export interface EngineSession {
  date: string;
  /** Programuke (løpende nummer fra epochMonday). */
  week: number;
  slot: number;
  type: SessionKind;
  title: string;
  description: string;
  distanceKm: number;
  targetZone: string;
  paceMinSec?: number;
  paceMaxSec?: number;
  hard: boolean;
  /** Forventet belastning – samme skala som formkurven (minutter × sone). */
  load: number;
  phase: number;
  phaseKey: PhaseKey;
  phaseName: string;
  goalId: number | null;
  light: boolean;
  /** Fast hendelse (løpsdag eller delmål) – flyttes ikke og lagres med en gang, også langt fram. */
  fixed: boolean;
  /** Satt når en grense i motoren endret økten – tekst brukeren kan lese. */
  limitNote?: string;
  /** Nedtrapping: distansen økten er kuttet fra, og kuttet i prosent. */
  refKm?: number;
  cutPct?: number;
}

export interface EngineWeek {
  monday: string;
  week: number;
  phase: number;
  phaseKey: PhaseKey;
  phaseName: string;
  goalId: number | null;
  light: boolean;
  km: number;
  /** De fire første ukene lagres som økter; resten er en skisse. */
  detail: boolean;
  sessions: EngineSession[];
}

export interface PhaseSpan {
  from: string;
  to: string;
  phaseKey: PhaseKey;
  phaseName: string;
  goalId: number | null;
}

export interface EnginePlan {
  weeks: EngineWeek[];
  sessions: EngineSession[];
  /** Fasene på tidslinja (datomål teller bakover; resten er grunntrening). */
  spans: PhaseSpan[];
  /** Målet som styrer planen i dag. */
  steering: { goalId: number | null; kind: GoalKind; title: string; phaseKey: PhaseKey; phaseName: string };
  /** Ting brukeren bør få vite: kort tid, tette mål, urealistisk mål. */
  warnings: string[];
}
