import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OutlineWeek } from "../api/client";
import { dateShort } from "../lib/format";
import "./planroad.css";

/**
 * «Veien videre»: hele planen på én linje – én søyle per uke.
 *
 * Søylene viser kilometer per uke. Fasene (grunntrening, bygging, spissing,
 * nedtrapping, restitusjon) ligger som bånd over, og mål med dato står som
 * flagg. De fire første ukene er lagret i detalj; resten er en skisse som
 * justeres uke for uke.
 *
 * Figuren er også bekreftelsen når et mål legges til, endres eller fjernes:
 * får den `from` (planen slik den er nå), glir søylene fra gammel høyde til ny.
 */

export interface RoadFlag {
  title: string;
  date: string;
  secondary?: boolean;
}

interface Props {
  weeks: OutlineWeek[];
  /** Planen før endringen – gir overgang fra gammel til ny. */
  from?: OutlineWeek[] | null;
  /** Løpte kilometer per uke før i dag (eldst først). */
  past?: { monday: string; km: number; runs: number }[];
  flags?: RoadFlag[];
}

const C = {
  teal: "#008094",
  done: "#4E5A5E",
  race: "#D7263D",
  ink: "#12262B",
  ink2: "#55676C",
  ink3: "#8A979B",
  grid: "#ECEEEF",
  line: "#E2E4E6",
  horizon: "#F3FBFC",
};

/** Fasebånd: farge og tekstfarge. Løpsuka hører til nedtrappingen. */
const PHASE: Record<string, { fill: string; text: string }> = {
  default: { fill: "#D8F3F6", text: "#0B4A55" },
  build: { fill: "#8FD6E1", text: "#06323A" },
  sharpen: { fill: "#1F8496", text: "#FFFFFF" },
  taper: { fill: "#DDD3F6", text: "#3B2A78" },
  race: { fill: "#DDD3F6", text: "#3B2A78" },
  recovery: { fill: "#E4E5E7", text: "#35363B" },
};

const H = 310;
const L = 46;
const R = 14;
const TOP = 84;
const BOT = H - 44;
const MIN_STEP = 10;

const MONTHS = ["jan", "feb", "mars", "apr", "mai", "juni", "juli", "aug", "sep", "okt", "nov", "des"];
const no = (n: number) => (Math.round(n * 10) / 10).toString().replace(".", ",");
const DAY = 86_400_000;
const ms = (iso: string) => new Date(iso.slice(0, 10) + "T12:00:00Z").getTime();
const phaseOf = (k: string) => (k === "race" ? "taper" : k);

/** Søyle med avrundet topp, flat mot grunnlinja. */
function bar(x: number, w: number, yBase: number, yTop: number, r: number): string {
  const h = yBase - yTop;
  if (h <= 0.5) return "";
  const rr = Math.min(r, w / 2, h);
  return `M${x} ${yBase}V${yTop + rr}Q${x} ${yTop} ${x + rr} ${yTop}H${x + w - rr}Q${x + w} ${yTop} ${x + w} ${yTop + rr}V${yBase}Z`;
}

const raceKm = (w?: OutlineWeek) => (w ? w.sessions.filter((s) => s.type === "race").reduce((a, s) => a + s.distanceKm, 0) : 0);
const hasTest = (w: OutlineWeek) => w.sessions.some((s) => s.type === "test");
const longKm = (w: OutlineWeek) => w.sessions.filter((s) => s.type === "long").reduce((a, s) => Math.max(a, s.distanceKm), 0);

export function PlanRoad({ weeks, from = null, past = [], flags = [] }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const [t, setT] = useState(1);
  const [intro, setIntro] = useState(true);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(280, el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Overgang: første visning vokser søylene fra grunnlinja; ved endring glir de fra gammel til ny.
  const first = useRef(true);
  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const isIntro = first.current;
    first.current = false;
    setIntro(isIntro);
    if (reduced || (!isIntro && !from)) {
      setT(1);
      return;
    }
    let raf = 0;
    let start: number | null = null;
    const dur = isIntro ? 700 : 750;
    const step = (now: number) => {
      start ??= now;
      const p = Math.min(1, (now - start) / dur);
      setT(1 - Math.pow(1 - p, 3));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    setT(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [weeks, from]);

  const P = past.length;
  const N = weeks.length;
  const total = P + N;
  const W = Math.max(width, L + R + total * MIN_STEP);
  const step = (W - L - R) / Math.max(1, total);
  const bw = Math.max(4, Math.min(30, step - 3));
  const x = (i: number) => L + (i + P) * step + (step - bw) / 2; // i < 0 = uker bak oss

  const maxKm = useMemo(() => {
    const all = [...weeks.map((w) => w.km), ...(from ?? []).map((w) => w.km), ...past.map((w) => w.km), 10];
    const m = Math.max(...all);
    const unit = m > 60 ? 20 : m > 24 ? 10 : 5;
    return Math.ceil((m * 1.05) / unit) * unit;
  }, [weeks, from, past]);
  const y = (km: number) => BOT - (km / maxKm) * (BOT - TOP - 6);
  const ticks = useMemo(() => {
    const unit = maxKm > 60 ? 20 : maxKm > 24 ? 10 : 5;
    const out: number[] = [];
    for (let v = unit; v <= maxKm; v += unit) out.push(v);
    return out;
  }, [maxKm]);

  // Sammenhengende faser → bånd
  const bands = (list: OutlineWeek[]) => {
    const out: { from: number; to: number; key: string; name: string }[] = [];
    list.forEach((w, i) => {
      const key = phaseOf(w.phaseKey);
      const last = out[out.length - 1];
      if (last && last.key === key) last.to = i + 1;
      else out.push({ from: i, to: i + 1, key, name: w.phaseName });
    });
    return out;
  };
  const drawBands = (list: OutlineWeek[], opacity: number, keyPrefix: string) =>
    opacity <= 0.01
      ? null
      : bands(list).map((b) => {
          const bx = L + (b.from + P) * step + 1;
          const bwid = (b.to - b.from) * step - 2;
          const c = PHASE[b.key] ?? PHASE.default;
          return (
            <g key={`${keyPrefix}${b.from}`} opacity={opacity}>
              <rect x={bx} y={50} width={Math.max(2, bwid)} height={20} rx={5} fill={c.fill} />
              {bwid > b.name.length * 6.7 + 14 && (
                <text x={bx + 8} y={64} style={{ fontSize: 11, fontWeight: 700, fill: c.text }}>
                  {b.name}
                </text>
              )}
            </g>
          );
        });

  const startMs = N ? ms(weeks[0].monday) : 0;
  const weekIndex = (iso: string) => Math.floor((ms(iso) - startMs) / (7 * DAY));

  // Flagg: annenhver høyde så navnene ikke kolliderer
  const placed = flags
    .map((f) => ({ ...f, i: weekIndex(f.date) }))
    .filter((f) => f.i >= 0 && f.i < N)
    .sort((a, b) => a.i - b.i);

  // Uten flagg trengs ikke plassen over fasebåndene
  const lift = placed.length ? 0 : 38;

  const months: { i: number; label: string }[] = [];
  for (let i = -P; i < N; i++) {
    const d = new Date(startMs + i * 7 * DAY);
    if (d.getUTCDate() <= 7) months.push({ i, label: MONTHS[d.getUTCMonth()] + (d.getUTCMonth() === 0 ? ` ${d.getUTCFullYear()}` : "") });
  }
  // Tynn ut månedsnavn når ukene står tett
  const monthEvery = step * 4.3 < 44 ? Math.ceil(44 / (step * 4.3)) : 1;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.floor((px - L) / step) - P;
    setHover(i >= -P && i < N ? i : null);
  }

  const tip = (() => {
    if (hover == null) return null;
    const mon = new Date(startMs + hover * 7 * DAY).toISOString();
    const left = Math.min(Math.max(x(hover) + bw / 2, 96), W - 96);
    if (hover < 0) {
      const p = past[hover + P];
      return { left, head: `Uke fra ${dateShort(mon)}`, lines: [`${no(p.km)} km løpt`, `${p.runs} ${p.runs === 1 ? "tur" : "turer"}`] };
    }
    const w = weeks[hover];
    const rk = raceKm(w);
    const lines = [
      `${w.phaseName}${w.light && w.phaseKey !== "taper" && w.phaseKey !== "race" ? " · lett uke" : ""}`,
      `${no(w.km)} km planlagt${rk ? ` (løpet ${no(rk)} km)` : ""}`,
    ];
    const extra = [longKm(w) ? `Langtur ${no(longKm(w))} km` : "", hasTest(w) ? "5 km-test" : "", w.detail ? "" : "skisse"].filter(Boolean).join(" · ");
    if (extra) lines.push(extra);
    return { left, head: `Uke fra ${dateShort(mon)}`, lines };
  })();

  const label = `Planen uke for uke, ${N} uker fram. ${bands(weeks)
    .map((b) => `${b.name} ${b.to - b.from} ${b.to - b.from === 1 ? "uke" : "uker"}`)
    .join(", ")}.`;

  return (
    <div className="road">
      <div className="road-scroll" ref={wrap}>
        <div className="road-inner" style={{ width: W }}>
          <svg
            viewBox={`0 ${lift} ${W} ${H - lift}`}
            width={W}
            height={H - lift}
            role="img"
            aria-label={label}
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
            onClick={onMove}
          >
            {/* de fire ukene som er lagret i detalj */}
            {N > 0 && <rect x={L + P * step} y={TOP - 6} width={step * weeks.filter((w) => w.detail).length} height={BOT - TOP + 6} fill={C.horizon} />}
            {ticks.map((v) => (
              <g key={v}>
                <line x1={L - 4} x2={W - R} y1={y(v)} y2={y(v)} stroke={C.grid} />
                <text x={L - 8} y={y(v) + 4} textAnchor="end" className="road-axis">
                  {v} km
                </text>
              </g>
            ))}
            <line x1={L - 4} x2={W - R} y1={BOT} y2={BOT} stroke={C.line} />

            {/* fasebånd: gammel plan toner ut, ny toner inn */}
            {from && t < 1 && drawBands(from, 1 - t, "o")}
            {drawBands(weeks, from && !intro ? t : 1, "n")}

            {/* uker bak oss: det som faktisk ble løpt */}
            {past.map((p, k) => (
              <path key={p.monday} d={bar(x(k - P), bw, BOT, y(p.km * (intro ? t : 1)), 4)} fill={C.done} />
            ))}

            {/* uker foran oss */}
            {weeks.map((w, i) => {
              const o = intro ? undefined : from?.[i];
              const startKm = intro ? 0 : (o?.km ?? (from ? 0 : w.km));
              const km = startKm + (w.km - startKm) * t;
              const rkTo = raceKm(w);
              const rkFrom = intro ? 0 : from ? raceKm(o) : rkTo;
              const rk = Math.min(km, rkFrom + (rkTo - rkFrom) * t);
              const yTop = y(km);
              const yRace = y(km - rk);
              const bx = x(i);
              const cx = bx + bw / 2;
              return (
                <g key={w.monday}>
                  {rk > 0.3 ? (
                    <>
                      <path d={bar(bx, bw, yRace - 2, yTop, 4)} fill={C.race} />
                      {km - rk > 0.3 && <rect x={bx} y={yRace} width={bw} height={Math.max(0, BOT - yRace)} fill={C.teal} opacity={w.detail ? 1 : 0.3} />}
                    </>
                  ) : w.detail ? (
                    <path d={bar(bx, bw, BOT, yTop, 4)} fill={C.teal} />
                  ) : (
                    <>
                      <path d={bar(bx, bw, BOT, yTop, 4)} fill={C.teal} opacity={0.28} />
                      <path d={bar(bx, bw, yTop + 3, yTop, 4)} fill={C.teal} />
                    </>
                  )}
                  {w.light && phaseOf(w.phaseKey) !== "taper" && t > 0.5 && (
                    <circle cx={cx} cy={BOT + 9} r={3} fill="#fff" stroke={C.ink3} strokeWidth={1.5} />
                  )}
                  {hasTest(w) && t > 0.5 && <rect x={cx - 4} y={yTop - 15} width={8} height={8} fill={C.ink} transform={`rotate(45 ${cx} ${yTop - 11})`} />}
                </g>
              );
            })}

            {/* måneder */}
            {months.map((m, k) =>
              k % monthEvery === 0 ? (
                <g key={m.i}>
                  <line x1={L + (m.i + P) * step} x2={L + (m.i + P) * step} y1={BOT} y2={BOT + 5} stroke={C.line} />
                  <text x={L + (m.i + P) * step + 3} y={BOT + 30} className="road-axis">
                    {m.label}
                  </text>
                </g>
              ) : null
            )}

            {/* i dag */}
            {N > 0 && (
              <g>
                <line x1={L + P * step} x2={L + P * step} y1={74} y2={BOT + 14} stroke={C.ink} strokeWidth={1.5} />
                <text x={L + P * step + 5} y={TOP + 6} className="road-today">
                  I dag
                </text>
              </g>
            )}

            {/* mål med dato */}
            {placed.map((f, k) => {
              const fx = x(f.i) + bw / 2;
              const ty = (placed.length - 1 - k) % 2 ? 36 : 17;
              const end = fx > W - 170;
              return (
                <g key={`${f.title}${f.date}`} opacity={from && !intro ? Math.max(0.25, t) : 1}>
                  <line x1={fx} x2={fx} y1={ty + 3} y2={50} stroke={C.race} strokeWidth={1.5} />
                  <circle cx={fx} cy={ty - 4} r={4.5} fill={f.secondary ? "#fff" : C.race} stroke={C.race} strokeWidth={1.5} />
                  <text x={end ? fx - 10 : fx + 10} y={ty} textAnchor={end ? "end" : "start"} className="road-flag">
                    {f.title} · {dateShort(f.date)}
                  </text>
                </g>
              );
            })}

            {hover != null && <rect x={L + (hover + P) * step} y={TOP - 6} width={step} height={BOT - TOP + 6} fill={C.ink} opacity={0.06} pointerEvents="none" />}
          </svg>
          {tip && (
            <div className="road-tip" style={{ left: tip.left, top: 78 - lift }} role="status">
              <b>{tip.head}</b>
              {tip.lines.map((l) => (
                <div key={l}>{l}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="road-legend" aria-hidden="true">
        {P > 0 && (
          <span>
            <i style={{ background: C.done }} />
            Løpt
          </span>
        )}
        <span>
          <i style={{ background: C.teal }} />
          Planlagt i detalj
        </span>
        <span>
          <i className="road-sketch" />
          Skisse
        </span>
        <span>
          <i style={{ background: C.race }} />
          Selve løpet
        </span>
        <span>
          <i className="road-light" />
          Lett uke
        </span>
        <span>
          <i className="road-test" />
          5 km-test
        </span>
      </div>

      <details className="road-table">
        <summary>Vis som tabell</summary>
        <table>
          <thead>
            <tr>
              <th>Uke fra</th>
              <th>Fase</th>
              <th>Km</th>
              <th>Merknad</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((w) => (
              <tr key={w.monday}>
                <td>{dateShort(w.monday)}</td>
                <td>{w.phaseName}</td>
                <td className="tnum">{no(w.km)}</td>
                <td>
                  {[w.light ? "lett uke" : "", hasTest(w) ? "5 km-test" : "", raceKm(w) ? "løp" : "", w.detail ? "" : "skisse"].filter(Boolean).join(", ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
