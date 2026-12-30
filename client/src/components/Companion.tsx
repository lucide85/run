import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PlannedSession, Workout } from "../api/client";
import { Button } from "./ui";
import {
  COMPANION_STAGES,
  CompanionMood,
  CompanionStage,
  MOOD_CAPTIONS,
  computeMood,
  computeStage,
  nextStageProgress,
  streakWeeks,
} from "../lib/companion";
import { CompanionFigure } from "./CompanionFigure";
import "./companion.css";

const CONFETTI_COLORS = ["#62C9D9", "#FF9F68", "#F5C13C", "#7A52CC", "#0E8540", "#D7263D"];

/** Figur du kan trykke på: kompisen gjør et lite hopp. */
export function PokeFigure({
  stage,
  mood,
  size,
  className,
}: {
  stage: CompanionStage;
  mood: CompanionMood;
  size: number;
  className?: string;
}) {
  const [poked, setPoked] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function poke() {
    setPoked(false);
    window.clearTimeout(timer.current);
    // Neste bilde: slik at animasjonen starter på nytt også ved raske trykk
    requestAnimationFrame(() => {
      setPoked(true);
      timer.current = window.setTimeout(() => setPoked(false), 800);
    });
  }
  return (
    <button type="button" className="companion-poke" onClick={poke} aria-label="Klapp kompisen">
      <CompanionFigure stage={stage} mood={mood} size={size} className={`${className ?? ""} ${poked ? "kf-poke" : ""}`} />
    </button>
  );
}

/**
 * Utviklingsseremonien: det gamle steget rister og lyser opp, så et glimt –
 * og det nye steget spretter fram med stråler og konfetti.
 */
function Ceremony({ stage, onClose }: { stage: CompanionStage; onClose: () => void }) {
  const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const [phase, setPhase] = useState<"before" | "after">(reduced || stage === 0 ? "after" : "before");
  useEffect(() => {
    if (phase !== "before") return;
    const t = window.setTimeout(() => setPhase("after"), 1150);
    return () => window.clearTimeout(t);
  }, [phase]);
  const info = COMPANION_STAGES[stage];
  const shown = phase === "before" ? ((stage - 1) as CompanionStage) : stage;

  return (
    <div className={`companion-overlay phase-${phase}`} role="dialog" aria-modal="true" aria-label="Kompisen din har utviklet seg">
      <div className="companion-overlay-inner">
        {phase === "after" && (
          <div className="companion-confetti" aria-hidden="true">
            {Array.from({ length: 18 }, (_, i) => (
              <i
                key={i}
                style={{
                  left: `${4 + ((i * 53) % 92)}%`,
                  background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
                  animationDelay: `${(i % 6) * 0.12}s`,
                  animationDuration: `${2 + (i % 5) * 0.22}s`,
                  width: i % 3 === 0 ? 6 : 8,
                }}
              />
            ))}
          </div>
        )}
        <div className="companion-stage">
          {phase === "after" && <div className="companion-rays" aria-hidden="true" />}
          <CompanionFigure
            key={phase}
            stage={shown}
            mood={phase === "after" ? "jubler" : "klar"}
            size={180}
            paused={phase === "before"}
            className="companion-overlay-figure"
            label=""
          />
          {phase === "after" && !reduced && <div className="companion-flash" aria-hidden="true" />}
        </div>
        <div className="companion-overlay-title">
          {phase === "before" ? "Noe skjer med kompisen din …" : `✨ Kompisen din har utviklet seg til ${info.name}!`}
        </div>
        <div className="companion-overlay-desc">{info.description}</div>
        <Button onClick={onClose} disabled={phase === "before"}>
          Fantastisk!
        </Button>
      </div>
    </div>
  );
}

function storageKey(userId?: number): string {
  return `companion.stage.${userId ?? 0}`;
}

function readStoredStage(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function writeStoredStage(key: string, stage: number): void {
  try {
    localStorage.setItem(key, String(stage));
  } catch {
    /* privat modus e.l. – kompisen tar det pent */
  }
}

export function Companion({
  sessions,
  workouts,
  userId,
}: {
  sessions: PlannedSession[];
  workouts: Workout[];
  userId?: number;
}) {
  const [ceremonyStage, setCeremonyStage] = useState<CompanionStage | null>(null);

  // All beregning i try/catch: feiler noe, rendrer vi heller ingenting
  // enn å velte resten av siden.
  const data = useMemo(() => {
    try {
      return {
        stage: computeStage(sessions),
        mood: computeMood(workouts),
        progress: nextStageProgress(sessions),
        streak: streakWeeks(sessions),
      };
    } catch (e) {
      console.warn("Companion: beregning feilet", e);
      return null;
    }
  }, [sessions, workouts]);

  const key = storageKey(userId);
  const stage = data?.stage;

  // Utviklingsseremoni: vis kun når lagret steg < beregnet steg.
  // Første gang (ingen lagret verdi) lagrer vi stille, uten seremoni.
  useEffect(() => {
    if (stage == null) return;
    const stored = readStoredStage(key);
    if (stored == null || stored > stage) {
      writeStoredStage(key, stage);
      return;
    }
    if (stored < stage) setCeremonyStage(stage);
  }, [stage, key]);

  if (!data) return null;

  const info = COMPANION_STAGES[data.stage];
  if (!info) return null;

  const { mood, progress, streak } = data;
  const pct =
    progress && progress.neededInStage > 0
      ? Math.min(100, (progress.doneInStage / progress.neededInStage) * 100)
      : 100;

  function closeCeremony() {
    if (ceremonyStage != null) writeStoredStage(key, ceremonyStage);
    setCeremonyStage(null);
  }

  return (
    <>
      <div className="card card-pad companion-card fadein">
        <div className="companion-row">
          <div className="companion-figure-wrap">
            <PokeFigure stage={data.stage} mood={mood} size={130} className="companion-figure" />
          </div>

          <div className="companion-info">
            <div className="companion-kicker">Treningskompis</div>
            <div className="companion-name">
              {info.name}
              {streak >= 3 && <span className="companion-streak">🔥 {streak} uker på rad</span>}
            </div>
            <div className="companion-caption">{MOOD_CAPTIONS[mood]}</div>

            {progress ? (
              <div className="companion-progress">
                <div className="companion-progress-track">
                  <div className="companion-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="companion-progress-label">
                  {progress.doneInStage} av {progress.neededInStage} økter til neste utvikling
                </div>
              </div>
            ) : (
              <div className="companion-progress-label">Maks nivå – for en duo! 🏅</div>
            )}
          </div>

          <Link to="/kompis" className="companion-link">
            Se kompisen →
          </Link>
        </div>
      </div>

      {ceremonyStage != null && COMPANION_STAGES[ceremonyStage] && (
        <Ceremony stage={ceremonyStage} onClose={closeCeremony} />
      )}
    </>
  );
}
