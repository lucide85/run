export interface PlannedSession {
  id: number;
  week: number;
  phase: number;
  phaseName: string;
  type: "easy" | "quality" | "long" | "race" | "test";
  slot: number;
  title: string;
  description: string;
  /** Målet økten hører til, og hvem som laget den: gammel plan, AI eller planmotoren. */
  goalId?: number | null;
  origin?: "legacy" | "ai" | "engine";
  lightWeek?: boolean;
  expectedLoad?: number | null;
  /** Forklaring når en av grensene har endret økten (f.eks. kortet ned til 10 %-taket). */
  limitNote?: string | null;
  targetZone?: string | null;
  targetPaceMinSec?: number | null;
  targetPaceMaxSec?: number | null;
  plannedDistanceKm?: number | null;
  date: string;
  status: "planned" | "completed" | "skipped" | "moved";
  aiAdjusted: boolean;
  notes?: string | null;
  watchTips?: string | null;
  watchTipsFor?: string | null;
  workoutId?: number | null;
  workout?: Workout | null;
}

export interface Workout {
  id: number;
  garminActivityId: string;
  startTime: string;
  sport?: string | null;
  name?: string | null;
  distanceKm?: number | null;
  durationSec?: number | null;
  avgHr?: number | null;
  maxHr?: number | null;
  avgPaceSecPerKm?: number | null;
  elevationGainM?: number | null;
  avgCadence?: number | null;
  calories?: number | null;
  hrZoneSecondsJson?: string | null;
  plannedSession?: PlannedSession | null;
}

export interface WorkoutDetail extends Workout {
  streams: { t: number; hr?: number; paceSecPerKm?: number; altitude?: number; distanceKm?: number; cadence?: number }[];
  laps: {
    index: number;
    distanceKm?: number;
    durationSec?: number;
    avgHr?: number;
    avgPaceSecPerKm?: number;
    /** "warmup" | "work" | "recovery" | "cooldown" | "unknown" – mangler i eldre svar */
    role?: string;
  }[];
  hrZoneSeconds: Record<string, number>;
  aiMessages: AiMessage[];
  /** Oppsummering av dragene når økten ser ut som intervaller (mangler i eldre svar) */
  workSummary?: {
    count: number;
    totalWorkSec: number;
    avgWorkDurationSec: number | null;
    avgWorkHr: number | null;
    avgWorkPaceSecPerKm: number | null;
    avgRecoverySec: number | null;
  } | null;
}

export interface AiMessage {
  id: number;
  workoutId?: number | null;
  role: "user" | "assistant" | "system";
  content: string;
  kind: "feedback" | "chat" | "plan_adjustment" | "plan_chat";
  createdAt: string;
}

export interface WeightLog {
  id: number;
  date: string;
  weightKg: number;
}

/** Det som styrer planen nå: nærmeste kommende hovedmål, ellers det stående målet. */
export interface Focus {
  kind: "date" | "default";
  goalId: number | null;
  title: string;
  date: string | null;
  distanceKm: number | null;
  daysLeft: number | null;
  phaseName: string | null;
  /** Uke 1–4 i blokka (4 = lett uke). Null når uka ikke har økter. */
  blockWeek: number | null;
  lightWeek: boolean;
  runsPerWeek: number;
}

export interface Goal {
  id: number;
  kind: "default" | "date" | "time" | "distance" | "habit";
  title: string;
  date: string | null;
  distanceKm: number | null;
  targetTimeSec: number | null;
  runsPerWeek: number | null;
  endDate: string | null;
  priority: "main" | "secondary";
  status: "active" | "done" | "cancelled";
  completedAt: string | null;
  /** Vanemål: uker i mål, og turer per uke de siste ukene (eldst først). */
  progress?: { weeks: number; hit: number; thisWeek: number; perWeek: { monday: string; runs: number; current: boolean }[] };
  /** Distanse-/tidsmål: beste så langt (km eller sekunder) i perioden vi har lett. */
  best?: { best: number | null; bestDate: string | null; workoutId: number | null; windowDays: number } | null;
  /** Det stående målet: siste test som er løpt. */
  lastTest?: { date: string; distanceKm: number | null; sec: number | null; workoutId: number | null } | null;
}

/** En rolig tur målt som tempo ved rolig puls (sek/km ved referansepulsen). */
export interface EasyPacePoint {
  date: string;
  workoutId: number;
  name: string | null;
  distanceKm: number | null;
  paceSec: number;
  /** Median av de sju siste turene – null til det er nok turer. */
  trendSec: number | null;
  /** Minutter av turen som lå i rolig sone. */
  zoneMin: number;
}

/** «Blir jeg bedre?»: tempo ved rolig puls tur for tur, og testene som er løpt. */
export interface EasyPaceData {
  refHr: number;
  zoneMin: number;
  zoneMax: number;
  points: EasyPacePoint[];
  tests: { date: string; distanceKm: number | null; sec: number | null; workoutId: number | null }[];
}

export interface GoalInput {
  kind: "date" | "time" | "distance" | "habit";
  title?: string;
  date?: string;
  distanceKm?: number;
  targetTimeSec?: number;
  runsPerWeek?: number;
  endDate?: string;
  priority?: "main" | "secondary";
}

export interface OutlineWeek {
  monday: string;
  week: number;
  phaseKey: string;
  phaseName: string;
  goalId: number | null;
  light: boolean;
  km: number;
  detail: boolean;
  sessions: { date: string; type: string; title: string; distanceKm: number; load: number; hard: boolean; limitNote?: string }[];
}

export interface PhaseSpan {
  from: string;
  to: string;
  phaseKey: string;
  phaseName: string;
  goalId: number | null;
}

export interface GoalsOverview {
  goals: Goal[];
  weeks: OutlineWeek[];
  spans: PhaseSpan[];
  steering: { goalId: number | null; kind: string; title: string; phaseKey: string; phaseName: string };
  warnings: string[];
  /** Løpte kilometer per uke før inneværende uke (eldst først). */
  past: { monday: string; km: number; runs: number }[];
}

/** Hva som vil endre seg hvis et mål legges til, endres eller fjernes. Ingenting er lagret. */
export interface GoalPreview {
  summary: string;
  changedWeeks: number;
  firstChange: string | null;
  sessionsRemoved: number;
  sessionsAdded: number;
  warnings: string[];
  current: OutlineWeek[];
  proposed: OutlineWeek[];
  spans: PhaseSpan[];
  conflict: { error: string; conflictWith: { id: number; title: string; date: string | null }[] } | null;
}

export interface Settings {
  race: { name: string; date: string | null };
  focus?: Focus;
  training: { startDate: string; days: string[]; maxHr: number; restHr: number; watchModel: string };
  role: "admin" | "user";
  nickname: string;
  garminConnected: boolean;
  googleEnabled: boolean;
  lastSync?: string | null;
  home: { lat: number | null; lon: number | null; place: string | null };
  limitHistoryToPlan?: boolean;
}

export interface GeoHit {
  name: string;
  type: string;
  municipality: string | null;
  county: string | null;
  lat: number;
  lon: number;
}

export interface RecordEntry {
  key: string;
  label: string;
  value: number;
  unit: "sec" | "km" | "m" | "secPerKm";
  workoutId: number | null;
  date: string;
  extra?: string;
}

export interface FitnessDay {
  date: string;
  load: number;
  ctl: number;
  atl: number;
  tsb: number;
}

export interface FitnessPredictionPoint {
  date: string;
  predictedSec: number;
  basedOn: "5k" | "1k";
}

export interface FitnessData {
  days: FitnessDay[];
  prediction: {
    current: FitnessPredictionPoint | null;
    history: FitnessPredictionPoint[];
  };
}

export interface WeatherForecast {
  date: string;
  tempMin: number;
  tempMax: number;
  windMax: number;
  precipMm: number;
  symbol: string;
}

export interface WeatherUpcoming {
  configured: boolean;
  place: string | null;
  sessions: { sessionId: number; date: string; forecast: WeatherForecast | null }[];
}

export interface Me {
  id: number;
  email: string;
  nickname: string;
  role: "admin" | "user";
  mustOnboard: boolean;
}

export interface AdminUser {
  id: number;
  email: string;
  nickname: string;
  role: "admin" | "user";
  mustOnboard: boolean;
  createdAt: string;
  lastGarminSync?: string | null;
}

export interface OnboardingAnswers {
  typicalDistanceKm?: number;
  typicalPace?: string;
  raceName?: string;
  /** Valgfri: uten løpsdato trener du mot det stående målet. */
  raceDate?: string;
  raceDistanceKm?: number;
  daysPerWeek: number;
  maxHr?: number;
  restHr?: number;
  other?: string;
}

export interface GenerateResult {
  needMoreInfo?: boolean;
  questions?: string[];
  created?: number;
  summary?: string;
  warnings?: string[];
}

export interface SyncResult {
  imported: number;
  skipped: number;
  matched: number;
  errors: string[];
}

export interface PlanProposal {
  /** Markdown: formvurdering + generell begrunnelse for endringene. */
  evaluation: string;
  changes: {
    sessionId: number;
    field: "description" | "title" | "date" | "plannedDistanceKm" | "targetZone" | "targetPace";
    before: string;
    after: string;
    change: string;
    reason: string;
  }[];
}

export interface RegenPlanSession {
  slot: number;
  type: "easy" | "quality" | "long" | "race";
  title: string;
  description: string;
  distanceKm?: number;
  targetZone?: string;
  paceMinSec?: number;
  paceMaxSec?: number;
}
export interface RegenPlanWeek {
  week: number;
  phase: number;
  phaseName: string;
  sessions: RegenPlanSession[];
}
export interface RegenProposal {
  summary: string;
  weeks: RegenPlanWeek[];
  raceName: string;
  raceDate: string;
  raceDistanceKm: number;
  weeksUntil: number;
}
export interface RegenerateInput {
  instructions?: string;
  raceName: string;
  raceDate: string;
  raceDistanceKm: number;
}

async function req<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    ...options,
  });
  if (res.status === 401) {
    // Gi appen beskjed om at innloggingen er utløpt (App.tsx lytter på denne)
    window.dispatchEvent(new Event("auth:expired"));
    throw new Error("UNAUTHORIZED");
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Feil: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  // auth
  authStatus: () => req<{ authenticated: boolean; local: boolean }>("/api/auth/status"),
  login: (username: string, password: string) =>
    req<{ ok: true }>("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  logout: () => req<{ ok: true }>("/api/auth/logout", { method: "POST" }),
  me: () => req<Me>("/api/me"),

  // plan
  structure: () => req<any>("/api/plan/structure"),
  sessions: () => req<PlannedSession[]>("/api/plan/sessions"),
  session: (id: number) => req<PlannedSession>(`/api/plan/sessions/${id}`),
  updateSession: (id: number, data: Partial<PlannedSession>) =>
    req<PlannedSession>(`/api/plan/sessions/${id}`, { method: "PATCH", body: JSON.stringify(data) }),

  // workouts
  workouts: () => req<Workout[]>("/api/workouts"),
  workout: (id: number) => req<WorkoutDetail>(`/api/workouts/${id}`),
  deleteWorkout: (id: number, allowResync = false) =>
    req<{ ok: true; ignored: boolean }>(`/api/workouts/${id}${allowResync ? "?resync=true" : ""}`, {
      method: "DELETE",
    }),

  // sync
  sync: (limit = 20) => req<SyncResult>("/api/sync", { method: "POST", body: JSON.stringify({ limit }) }),

  // settings
  settings: () => req<Settings>("/api/settings"),
  geoSearch: (q: string) => req<{ hits: GeoHit[] }>(`/api/geo/search?q=${encodeURIComponent(q)}`),
  updateSettings: (
    data: Partial<Settings["training"]> & {
      homeLat?: number | null;
      homeLon?: number | null;
      homePlace?: string | null;
      limitHistoryToPlan?: boolean;
    }
  ) =>
    req<{ ok: true; regenerated: boolean }>("/api/settings", { method: "PUT", body: JSON.stringify(data) }),
  connectGarmin: (email: string, password: string) =>
    req<{ ok: true; mfaRequired: boolean }>("/api/settings/garmin", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  submitGarminMfa: (code: string) =>
    req<{ ok: true }>("/api/settings/garmin/mfa", { method: "POST", body: JSON.stringify({ code }) }),
  disconnectGarmin: () => req<{ ok: true }>("/api/settings/garmin", { method: "DELETE" }),

  // onboarding / AI-plan
  generatePlan: (answers: OnboardingAnswers, force = false) =>
    req<GenerateResult>("/api/onboarding/generate", { method: "POST", body: JSON.stringify({ answers, force }) }),

  // mål (v2)
  goals: () => req<GoalsOverview>("/api/goals"),
  easyPace: () => req<EasyPaceData>("/api/goals/easy-pace"),
  goalPreview: (body: { action: "add" | "update" | "remove"; id?: number; goal?: GoalInput; demoteGoalId?: number }) =>
    req<GoalPreview>("/api/goals/preview", { method: "POST", body: JSON.stringify(body) }),
  goalAdd: (body: { goal: GoalInput; demoteGoalId?: number }) =>
    req<{ goal: Goal; created: number; removed: number; warnings: string[] }>("/api/goals", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  goalUpdate: (id: number, body: { goal: GoalInput; demoteGoalId?: number }) =>
    req<{ goal: Goal; created: number; removed: number; warnings: string[] }>(`/api/goals/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  goalRemove: (id: number) =>
    req<{ ok: true; created: number; removed: number; warnings: string[] }>(`/api/goals/${id}`, { method: "DELETE" }),

  // admin
  adminUsers: () => req<AdminUser[]>("/api/admin/users"),
  adminCreateUser: (email: string, nickname: string) =>
    req<{ id: number; email: string; nickname: string; password: string }>("/api/admin/users", {
      method: "POST",
      body: JSON.stringify({ email, nickname }),
    }),
  adminResetPassword: (id: number) =>
    req<{ password: string }>(`/api/admin/users/${id}/reset-password`, { method: "POST" }),
  adminDeleteUser: (id: number) => req<{ ok: true }>(`/api/admin/users/${id}`, { method: "DELETE" }),

  // rekorder / form / vær
  records: () => req<{ records: RecordEntry[] }>("/api/records"),
  fitness: () => req<FitnessData>("/api/fitness"),
  weatherUpcoming: () => req<WeatherUpcoming>("/api/weather/upcoming"),

  // weight
  weight: () => req<WeightLog[]>("/api/weight"),
  addWeight: (date: string, weightKg: number) =>
    req<WeightLog>("/api/weight", { method: "POST", body: JSON.stringify({ date, weightKg }) }),
  deleteWeight: (id: number) => req<{ ok: true }>(`/api/weight/${id}`, { method: "DELETE" }),

  // ai
  evaluate: (workoutId: number) =>
    req<AiMessage>(`/api/ai/workouts/${workoutId}/evaluate`, { method: "POST" }),
  aiMessages: (workoutId: number) => req<AiMessage[]>(`/api/ai/workouts/${workoutId}/messages`),
  chat: (workoutId: number, message: string) =>
    req<AiMessage>(`/api/ai/workouts/${workoutId}/chat`, { method: "POST", body: JSON.stringify({ message }) }),
  watchTips: (sessionId: number, force = false) =>
    req<{ tips: string; cached: boolean }>(
      `/api/ai/sessions/${sessionId}/watch-tips${force ? "?force=true" : ""}`,
      { method: "POST" }
    ),
  // Manuell kobling av planlagt økt ↔ treningsøkt (null = fjern kobling)
  linkSessionWorkout: (sessionId: number, workoutId: number | null) =>
    req<PlannedSession>(`/api/plan/sessions/${sessionId}/link`, {
      method: "PATCH",
      body: JSON.stringify({ workoutId }),
    }),
  // AI-chat om en planlagt økt
  sessionMessages: (sessionId: number) => req<AiMessage[]>(`/api/ai/sessions/${sessionId}/messages`),
  sessionChat: (sessionId: number, message: string) =>
    req<AiMessage>(`/api/ai/sessions/${sessionId}/chat`, { method: "POST", body: JSON.stringify({ message }) }),
  proposePlan: () => req<PlanProposal>("/api/ai/plan/propose", { method: "POST" }),
  applyPlan: (proposal: PlanProposal) =>
    req<{ ok: true }>("/api/ai/plan/apply", { method: "POST", body: JSON.stringify(proposal) }),
  regeneratePropose: (input: RegenerateInput) =>
    req<RegenProposal>("/api/ai/plan/regenerate", { method: "POST", body: JSON.stringify(input) }),
  regenerateApply: (proposal: RegenProposal) =>
    req<{ ok: true; created: number; removed: number }>("/api/ai/plan/regenerate/apply", {
      method: "POST",
      body: JSON.stringify(proposal),
    }),
};
