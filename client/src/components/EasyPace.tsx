import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EasyPaceData, EasyPacePoint } from "../api/client";
import { dateNo, dateShort, pace, timeHms } from "../lib/format";
import "./easypace.css";

/**
 * «Blir jeg bedre?» – poengtavla for det stående målet.
 *
 * Tempo ved rolig puls over tid: hver prikk er en rolig tur, linja er medianen
 * av de sju siste. Blir formen bedre, går linja oppover (raskere på samme puls).
 * Under ligger testene som er løpt, og neste test når den er nær.
 */

interface Props {
  data: EasyPaceData;
  /** Dato for neste planlagte test (YYYY-MM-DD), hvis det står en i planen. */
  nextTest?: string | null;
  onOpenWorkout?: (id: number) => void;
}

const C = {
  teal: "#008094",
  ink: "#12262B",
  ink2: "#55676C",
  ink3: "#8A979B",
  grid: "#ECEEEF",
  line: "#E2E4E6",
};

const DAY = 86_400_000;
const RANGES = [
  { days: 92, label: "3 mnd" },
  { days: 183, label: "6 mnd" },
  { days: 366, label: "1 år" },
];
const MONTHS = ["jan", "feb", "mars", "apr", "mai", "juni", "juli", "aug", "sep", "okt", "nov", "des"];

const L = 44;
const R = 16;
const TOP = 24;
const BOT = 196;
/** Linja brytes når det er lenger enn dette mellom to turer. */
const GAP_DAYS = 42;

const at = (iso: string) => new Date(iso.slice(0, 10) + "T12:00:00").getTime();
const km = (n: number) => `${(Math.round(n * 10) / 10).toString().replace(".", ",")} km`;

/** 21 → «21 sek», 65 → «1 min 5 sek» */
function secText(sec: number): string {
  const s = Math.round(Math.abs(sec));
  return s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} sek` : ""}` : `${s} sek`;
}

export interface EasyPaceSummary {
  /** Tallet å vise: trenden hvis den finnes, ellers siste tur. */
  paceSec: number;
  trend: boolean;
  date: string;
  /** Sekunder per km raskere (+) eller saktere (−) enn ved starten av perioden. */
  deltaSec: number | null;
  since: string | null;
  /** Dager siden siste måling. */
  daysOld: number;
}

/** Tallet på poengtavla, og endringen gjennom perioden. Null når ingen tur er målt. */
export function easyPaceSummary(data: EasyPaceData, days: number, now = Date.now()): EasyPaceSummary | null {
  const pts = data.points;
  if (!pts.length) return null;
  const last = pts[pts.length - 1];
  const cur = last.trendSec != null ? last : null;
  const base = cur ? (pts.find((p) => p.trendSec != null && at(p.date) >= now - days * DAY) ?? null) : null;
  // For kort tid mellom de to målingene sier ingenting om formen
  const far = cur != null && base != null && at(cur.date) - at(base.date) >= 21 * DAY;
  return {
    paceSec: cur?.trendSec ?? last.paceSec,
    trend: cur != null,
    date: last.date,
    deltaSec: far ? base!.trendSec! - cur!.trendSec! : null,
    since: far ? base!.date : null,
    daysOld: Math.round((now - at(last.date)) / DAY),
  };
}

/** «21 sek raskere per km siden 28. juni» – med retning, så ikonet ikke bærer det alene. */
export function easyPaceDelta(s: EasyPaceSummary): { text: string; dir: "up" | "down" | "flat" } | null {
  if (s.deltaSec == null || !s.since) return null;
  const since = dateShort(s.since).replace(/\.$/, "");
  // Under fem sekunder er innenfor det linja vingler fra uke til uke
  if (s.deltaSec >= 5) return { text: `${secText(s.deltaSec)} raskere per km siden ${since}`, dir: "up" };
  if (s.deltaSec <= -5) return { text: `${secText(s.deltaSec)} saktere per km siden ${since}`, dir: "down" };
  return { text: `Uendret siden ${since}`, dir: "flat" };
}

export function EasyPace({ data, nextTest = null, onOpenWorkout }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const clipId = useId().replace(/:/g, "");
  const [width, setWidth] = useState(560);
  const [now] = useState(() => Date.now());
  // Seks måneder som utgangspunkt – ett år når de fleste turene er eldre enn det
  const [days, setDays] = useState(() => {
    const recent = data.points.filter((p) => at(p.date) >= now - 183 * DAY).length;
    return recent >= 3 || recent === data.points.length ? 183 : 366;
  });
  const [hover, setHover] = useState<number | null>(null);
  const [picked, setPicked] = useState<EasyPacePoint | null>(null);
  const [t, setT] = useState(1);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(260, el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Linja tegnes fra venstre mot høyre – én gang, og ikke ved redusert bevegelse
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let start: number | null = null;
    const step = (ts: number) => {
      start ??= ts;
      const p = Math.min(1, (ts - start) / 900);
      setT(1 - Math.pow(1 - p, 3));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    setT(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const summary = useMemo(() => easyPaceSummary(data, days, now), [data, days, now]);
  const delta = summary ? easyPaceDelta(summary) : null;

  if (!summary) {
    return (
      <div className="ep-empty">
        <i className="fa-solid fa-heart-pulse" />
        <div>
          <b>Ingen målinger ennå</b>
          <span>
            Løp en rolig tur på minst 20 minutter med pulsmåler, så kommer det første punktet. Rolig sone for deg er puls {data.zoneMin}–{data.zoneMax} –
            stemmer ikke det, kan du rette makspuls og hvilepuls i Innstillinger.
          </span>
        </div>
      </div>
    );
  }

  const t0 = now - days * DAY;
  const pts = data.points.filter((p) => at(p.date) >= t0);
  const tests = data.tests.filter((x) => at(x.date) >= t0);
  // Neste test vises i figuren bare når den er så nær at den ikke klemmer sammen resten
  const nextMs = nextTest ? at(nextTest) : null;
  const showNext = nextMs != null && nextMs > now - DAY && nextMs - now <= Math.min(70, days * 0.25) * DAY;
  const t1 = showNext ? nextMs! + 5 * DAY : now + DAY;
  const strip = tests.length > 0 || showNext;

  const W = width;
  const H = strip ? 316 : 226;
  const x = (ms: number) => L + ((ms - t0) / (t1 - t0)) * (W - L - R);

  // Tempoakse: pene steg, raskere oppover
  const vals = pts.flatMap((p) => (p.trendSec != null ? [p.paceSec, p.trendSec] : [p.paceSec]));
  const lo = vals.length ? Math.min(...vals) : 360;
  const hi = vals.length ? Math.max(...vals) : 480;
  const unit = [5, 10, 15, 20, 30, 60, 120, 300].find((u) => (hi - lo) / u <= 4) ?? 600;
  let y0 = Math.floor(lo / unit) * unit;
  let y1 = Math.ceil(hi / unit) * unit;
  if (y0 === y1) {
    y0 -= unit;
    y1 += unit;
  }
  const y = (sec: number) => TOP + ((sec - y0) / (y1 - y0)) * (BOT - TOP);
  const ticks: number[] = [];
  for (let v = y0; v <= y1; v += unit) ticks.push(v);

  // Måneder langs tidsaksen
  const months: { ms: number; label: string }[] = [];
  {
    const d = new Date(t0);
    let m = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    while (m.getTime() <= t1) {
      months.push({ ms: m.getTime(), label: MONTHS[m.getMonth()] + (m.getMonth() === 0 ? ` ${m.getFullYear()}` : "") });
      m = new Date(m.getFullYear(), m.getMonth() + 1, 1);
    }
  }
  const monthPx = ((W - L - R) / (t1 - t0)) * 30.4 * DAY;
  const monthEvery = Math.max(1, Math.ceil(40 / monthPx));

  // Trendlinja i sammenhengende stykker
  const segs: string[] = [];
  {
    let cur = "";
    let prev: EasyPacePoint | null = null;
    const flush = () => {
      if (cur.includes("L")) segs.push(cur);
      cur = "";
      prev = null;
    };
    for (const p of pts) {
      if (p.trendSec == null) {
        flush();
        continue;
      }
      if (prev && at(p.date) - at((prev as EasyPacePoint).date) > GAP_DAYS * DAY) flush();
      cur += `${cur ? "L" : "M"}${x(at(p.date)).toFixed(1)},${y(p.trendSec).toFixed(1)}`;
      prev = p;
    }
    flush();
  }
  const end = [...pts].reverse().find((p) => p.trendSec != null) ?? null;

  // Teststripa
  const S_TOP = 240;
  const S_MID = 284;
  const timed = tests.filter((x) => x.sec != null);
  const tLo = timed.length ? Math.min(...timed.map((x) => x.sec!)) : 0;
  const tHi = timed.length ? Math.max(...timed.map((x) => x.sec!)) : 0;
  const ty = (sec: number | null) => (sec == null || tHi === tLo ? S_MID : S_MID - 10 + ((sec - tLo) / (tHi - tLo)) * 20);
  const sameKm = tests.every((x) => x.distanceKm === tests[0]?.distanceKm);
  const stripLabel = tests.length && sameKm && tests[0].distanceKm ? `${km(tests[0].distanceKm)}-test` : "Tester";

  function onPoint(e: React.PointerEvent<SVGSVGElement>) {
    if (!pts.length) return;
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(x(at(p.date)) - px) < Math.abs(x(at(pts[best].date)) - px)) best = i;
    });
    setHover(best);
    setPicked(pts[best]);
  }

  const hp = hover != null ? pts[hover] : null;
  const shown = picked ?? data.points[data.points.length - 1];

  return (
    <div className="ep">
      <div className="ep-head">
        <div className="ep-big">
          <div className="tnum">
            {pace(summary.paceSec)}
            <small> /km</small>
          </div>
          <span>
            {summary.trend ? `ved rolig puls (${data.refHr} slag/min)` : `ved rolig puls (${data.refHr}) på siste tur – trenden kommer etter tre turer`}
          </span>
        </div>
        <div className="ep-side">
          {delta && (
            <div className={`ep-delta ${delta.dir}`}>
              <i className={`fa-solid ${delta.dir === "up" ? "fa-arrow-trend-up" : delta.dir === "down" ? "fa-arrow-trend-down" : "fa-minus"}`} />
              {delta.text}
            </div>
          )}
          {summary.daysOld > 21 && <div className="ep-old">Sist målt {dateShort(summary.date).replace(/\.$/, "")}</div>}
        </div>
      </div>

      <div className="ep-bar">
        <div className="ep-legend">
          <span>
            <i className="ep-dot" />
            Rolig tur
          </span>
          <span>
            <i className="ep-line" />
            Median av de sju siste
          </span>
        </div>
        <div className="ep-ranges" role="group" aria-label="Periode">
          {RANGES.map((r) => (
            <button key={r.days} className={r.days === days ? "on" : ""} aria-pressed={r.days === days} onClick={() => { setDays(r.days); setHover(null); }}>
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ep-plot" ref={wrap}>
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Tempo ved rolig puls de siste ${RANGES.find((r) => r.days === days)?.label}. ${pts.length} rolige turer.${delta ? ` ${delta.text}.` : ""}`}
          onPointerMove={onPoint}
          onPointerDown={onPoint}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <clipPath id={clipId}>
              <rect x={0} y={0} width={L + (W - L) * t} height={H} />
            </clipPath>
          </defs>

          <text x={0} y={11} className="ep-axis">
            min/km – raskere oppover
          </text>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={C.grid} />
              <text x={L - 8} y={y(v) + 4} textAnchor="end" className="ep-axis tnum">
                {pace(v)}
              </text>
            </g>
          ))}
          <line x1={L} x2={W - R} y1={BOT + 8} y2={BOT + 8} stroke={C.line} />
          {months.map((m, i) => (
            <g key={m.ms}>
              <line x1={x(m.ms)} x2={x(m.ms)} y1={BOT + 8} y2={BOT + 13} stroke={C.line} />
              {i % monthEvery === 0 && x(m.ms) < W - R - 22 && (
                <text x={x(m.ms) + 4} y={BOT + 23} className="ep-axis">
                  {m.label}
                </text>
              )}
            </g>
          ))}

          {showNext && (
            <g>
              <line x1={x(now)} x2={x(now)} y1={TOP - 6} y2={H - 14} stroke={C.ink3} />
              <text x={x(now) - 5} y={TOP + 4} textAnchor="end" className="ep-axis">
                i dag
              </text>
            </g>
          )}

          {pts.length === 0 && (
            <text x={(L + W - R) / 2} y={(TOP + BOT) / 2} textAnchor="middle" className="ep-axis">
              Ingen rolige turer målt i denne perioden
            </text>
          )}

          <g clipPath={`url(#${clipId})`}>
            {pts.map((p, i) => (
              <circle key={p.workoutId} cx={x(at(p.date))} cy={y(p.paceSec)} r={3.5} fill={C.teal} opacity={hover === i ? 0 : 0.3} />
            ))}
            {segs.map((d) => (
              <path key={d} d={d} fill="none" stroke={C.teal} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {end && <circle cx={x(at(end.date))} cy={y(end.trendSec!)} r={5} fill={C.teal} stroke="#fff" strokeWidth={2} />}

            {strip && (
              <g>
                <text x={0} y={S_TOP + 4} className="ep-strip">
                  {stripLabel}
                </text>
                <line x1={L} x2={W - R} y1={H - 14} y2={H - 14} stroke={C.line} />
                {sameKm && timed.length > 1 && (
                  <path d={timed.map((x0, i) => `${i ? "L" : "M"}${x(at(x0.date)).toFixed(1)},${ty(x0.sec).toFixed(1)}`).join("")} fill="none" stroke={C.ink} strokeWidth={2} />
                )}
                {tests.map((x0) => (
                  <g key={x0.date}>
                    <circle cx={x(at(x0.date))} cy={ty(x0.sec)} r={5} fill={C.ink} stroke="#fff" strokeWidth={2} />
                    <text x={x(at(x0.date))} y={ty(x0.sec) - 10} textAnchor="middle" className="ep-testval tnum">
                      {x0.sec != null ? timeHms(x0.sec) : "løpt"}
                      {!sameKm && x0.distanceKm ? ` (${km(x0.distanceKm)})` : ""}
                    </text>
                  </g>
                ))}
                {showNext && (
                  <g>
                    <circle cx={x(nextMs!)} cy={S_MID} r={5} fill="#fff" stroke={C.ink} strokeWidth={1.5} strokeDasharray="3 2" />
                    <text x={Math.min(x(nextMs!), W - R)} y={S_MID - 10} textAnchor={x(nextMs!) > W - 60 ? "end" : "middle"} className="ep-axis">
                      neste: {dateShort(nextTest!)}
                    </text>
                  </g>
                )}
              </g>
            )}
          </g>

          {hp && (
            <g pointerEvents="none">
              <line x1={x(at(hp.date))} x2={x(at(hp.date))} y1={TOP - 6} y2={BOT + 8} stroke={C.ink} opacity={0.3} />
              <circle cx={x(at(hp.date))} cy={y(hp.paceSec)} r={5} fill={C.teal} stroke="#fff" strokeWidth={2} />
            </g>
          )}
        </svg>

        {hp && (
          <div className="ep-tip" style={{ left: Math.min(Math.max(x(at(hp.date)), 92), W - 92) }}>
            <b>{dateNo(hp.date)}</b>
            <div>Denne turen: {pace(hp.paceSec)} /km</div>
            {hp.trendSec != null && <div>Median siste sju: {pace(hp.trendSec)} /km</div>}
            <div>{hp.zoneMin} min i rolig sone</div>
          </div>
        )}
      </div>

      <div className="ep-picked">
        <span>
          {picked ? "Valgt tur" : "Siste rolige tur"}: <b>{dateNo(shown.date)}</b>
          {shown.distanceKm ? ` · ${km(shown.distanceKm)}` : ""} · <b className="tnum">{pace(shown.paceSec)} /km</b> ved puls {data.refHr}
        </span>
        {onOpenWorkout && (
          <button className="ep-link" onClick={() => onOpenWorkout(shown.workoutId)}>
            Se turen
          </button>
        )}
      </div>

      <details className="ep-table">
        <summary>Vis som tabell</summary>
        <table>
          <thead>
            <tr>
              <th>Dato</th>
              <th>Tempo ved puls {data.refHr}</th>
              <th>Median siste sju</th>
              <th>Min i rolig sone</th>
            </tr>
          </thead>
          <tbody>
            {[...pts].reverse().map((p) => (
              <tr key={p.workoutId}>
                <td>{dateShort(p.date)}</td>
                <td className="tnum">{pace(p.paceSec)}</td>
                <td className="tnum">{p.trendSec != null ? pace(p.trendSec) : "–"}</td>
                <td className="tnum">{p.zoneMin}</td>
              </tr>
            ))}
            {tests.map((x0) => (
              <tr key={`t${x0.date}`}>
                <td>{dateShort(x0.date)}</td>
                <td colSpan={3}>
                  Test{x0.distanceKm ? ` ${km(x0.distanceKm)}` : ""}: <span className="tnum">{x0.sec != null ? timeHms(x0.sec) : "løpt"}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Slik regnes det: farten i de delene av turen der pulsen ligger i rolig sone ({data.zoneMin}–{data.zoneMax}), uten de ti første minuttene, regnet om til puls {data.refHr}.
          Turen må ha minst ti minutter i sonen. Intervalløkter, tester og løp er ikke med. Bakker og varme kan flytte enkeltturer – se på linja, ikke prikkene.
        </p>
      </details>
    </div>
  );
}
