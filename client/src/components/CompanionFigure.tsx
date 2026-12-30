import { useId } from "react";
import {
  COMPANION_STAGES,
  COMPANION_STYLE,
  CompanionMood,
  CompanionStage,
  handleStageImageError,
  stageImageUrl,
} from "../lib/companion";
import "./companion.css";

/**
 * Treningskompisen, tegnet i kode (SVG) – en rund, turkis fugl som klekkes
 * fra egget og vokser seg til løper.
 *
 * Figuren er bygget av løse deler (kropp, øyne, vinger, bein, dusk, tilbehør),
 * så hver del kan bevege seg for seg: den blunker, tripper, hopper, sover og
 * vifter med kappen. All bevegelse ligger i companion.css og styres av
 * klassene kf-s<steg> og kf-<humør> på <svg>-elementet.
 *
 * Samme øyne og farger på alle steg, så figuren beholder identiteten.
 */

/** CSS-vennlige klassenavn uten æøå. */
export const MOOD_CLASS: Record<CompanionMood, string> = {
  jubler: "jubler",
  fornøyd: "fornoyd",
  klar: "klar",
  døser: "doser",
};

const INK = "#22333B";
const GROUND = 180;

/** Kroppens midtpunkt og halvakser per steg (viewBox 200×200). */
const SHAPE: Record<number, { cy: number; rx: number; ry: number }> = {
  1: { cy: 114, rx: 43, ry: 41 },
  2: { cy: 111, rx: 49, ry: 46 },
  3: { cy: 99, rx: 46, ry: 51 },
  4: { cy: 98, rx: 44, ry: 52 },
  5: { cy: 98, rx: 47, ry: 53 },
};

/** Eggformet kropp: litt bredere nederst enn øverst. */
function bodyPath(cy: number, rx: number, ry: number): string {
  const t = cy - ry;
  const b = cy + ry;
  const l = 100 - rx;
  const r = 100 + rx;
  return (
    `M100 ${t} C${100 + rx * 0.62} ${t} ${r} ${cy - ry * 0.28} ${r} ${cy + ry * 0.18} ` +
    `C${r} ${cy + ry * 0.72} ${100 + rx * 0.6} ${b} 100 ${b} ` +
    `C${100 - rx * 0.6} ${b} ${l} ${cy + ry * 0.72} ${l} ${cy + ry * 0.18} ` +
    `C${l} ${cy - ry * 0.28} ${100 - rx * 0.62} ${t} 100 ${t}Z`
  );
}

/** Firetakket glitter-stjerne rundt (x, y). */
function sparkle(x: number, y: number, r: number): string {
  const k = r * 0.28;
  return `M${x} ${y - r}L${x + k} ${y - k}L${x + r} ${y}L${x + k} ${y + k}L${x} ${y + r}L${x - k} ${y + k}L${x - r} ${y}L${x - k} ${y - k}Z`;
}

function Eye({ x, y, look }: { x: number; y: number; look: "open" | "closed" | "happy" }) {
  if (look === "closed") {
    return <path d={`M${x - 8} ${y + 1}Q${x} ${y + 8} ${x + 8} ${y + 1}`} stroke={INK} strokeWidth={3.2} fill="none" strokeLinecap="round" />;
  }
  if (look === "happy") {
    return <path d={`M${x - 8} ${y + 4}Q${x} ${y - 8} ${x + 8} ${y + 4}`} stroke={INK} strokeWidth={3.6} fill="none" strokeLinecap="round" />;
  }
  return (
    <g className="kf-eye">
      <ellipse cx={x} cy={y} rx={8.6} ry={10.2} fill={INK} />
      <circle cx={x - 3} cy={y - 4} r={3.2} fill="#fff" />
      <circle cx={x + 3.2} cy={y + 4.4} r={1.5} fill="#fff" opacity={0.9} />
    </g>
  );
}

export function CompanionFigure({
  stage,
  mood = "klar",
  size = 130,
  locked = false,
  paused = false,
  className = "",
  label,
}: {
  stage: CompanionStage;
  mood?: CompanionMood;
  size?: number;
  /** Låst steg i galleriet: vises som mørk silhuett. */
  locked?: boolean;
  /** Stå stille (f.eks. små figurer i galleriet). */
  paused?: boolean;
  className?: string;
  label?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const id = (name: string) => `kf${uid}${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  const alt = label ?? `Treningskompisen din: ${COMPANION_STAGES[stage]?.name ?? ""}`;

  // De eldre, ferdig rendrede bildene kan fortsatt brukes (se lib/companion.ts).
  if (COMPANION_STYLE === "bilde") {
    return (
      <img
        src={stageImageUrl(stage)}
        data-stage={stage}
        onError={handleStageImageError}
        alt={alt}
        className={`kf-img ${locked ? "kf-locked" : ""} ${className}`}
        width={size}
        height={size}
      />
    );
  }

  const cls = `kf kf-s${stage} kf-${MOOD_CLASS[mood]} ${locked ? "kf-locked" : ""} ${paused || locked ? "kf-paused" : ""} ${className}`;
  const asleep = mood === "døser";
  const cheering = mood === "jubler";

  const defs = (
    <defs>
      <radialGradient id={id("body")} cx="0.34" cy="0.26" r="0.95">
        <stop offset="0%" stopColor="#A6ECF1" />
        <stop offset="45%" stopColor="#2FB4C4" />
        <stop offset="100%" stopColor="#00788B" />
      </radialGradient>
      <radialGradient id={id("rim")} cx="0.5" cy="0.42" r="0.62">
        <stop offset="70%" stopColor="#fff" stopOpacity="0" />
        <stop offset="100%" stopColor="#004B57" stopOpacity="0.28" />
      </radialGradient>
      <radialGradient id={id("shell")} cx="0.36" cy="0.26" r="0.95">
        <stop offset="0%" stopColor="#FFFDF6" />
        <stop offset="60%" stopColor="#FBEBD0" />
        <stop offset="100%" stopColor="#E8C795" />
      </radialGradient>
      <linearGradient id={id("beak")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#FFC673" />
        <stop offset="100%" stopColor="#F07F2E" />
      </linearGradient>
      <linearGradient id={id("band")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#FFB07E" />
        <stop offset="100%" stopColor="#EE7A40" />
      </linearGradient>
      <linearGradient id={id("gold")} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#FFE9A3" />
        <stop offset="50%" stopColor="#F5C13C" />
        <stop offset="100%" stopColor="#D4930F" />
      </linearGradient>
      <linearGradient id={id("visor")} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#FFE08A" />
        <stop offset="100%" stopColor="#FF7E4D" />
      </linearGradient>
      <linearGradient id={id("cape")} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#FFAA72" />
        <stop offset="100%" stopColor="#E25A2A" />
      </linearGradient>
    </defs>
  );

  // ───────────── Steg 0: egget ─────────────
  if (stage === 0) {
    return (
      <svg viewBox="0 0 200 200" width={size} height={size} className={cls} role="img" aria-label={alt}>
        {defs}
        <ellipse className="kf-shadow" cx={100} cy={183} rx={44} ry={7} fill="#0A3A42" opacity={0.16} />
        <g className="kf-hop">
          <g className="kf-egg">
            <path d="M100 40C132 40 149 88 149 123C149 157 128 179 100 179C72 179 51 157 51 123C51 88 68 40 100 40Z" fill={url("shell")} />
            <circle cx={76} cy={134} r={9} fill="#62C9D9" opacity={0.75} />
            <circle cx={126} cy={152} r={7} fill="#62C9D9" opacity={0.7} />
            <circle cx={70} cy={88} r={5} fill="#62C9D9" opacity={0.6} />
            <circle cx={124} cy={80} r={8} fill="#FFB07E" opacity={0.85} />
            <circle cx={88} cy={162} r={5} fill="#FFB07E" opacity={0.8} />
            <path d="M100 40C132 40 149 88 149 123C149 157 128 179 100 179C72 179 51 157 51 123C51 88 68 40 100 40Z" fill={url("rim")} opacity={0.55} />
            <ellipse cx={82} cy={70} rx={11} ry={18} fill="#fff" opacity={0.6} transform="rotate(-20 82 70)" />
            {/* sprekken – og noen som titter ut */}
            <path d="M60 110L71 102L84 107" stroke="#B48A55" strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M116 107L129 101L140 109" stroke="#B48A55" strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            {asleep ? (
              <path d="M84 107L92 101L100 108L108 101L116 107" stroke="#B48A55" strokeWidth={2.6} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <g className="kf-peek">
                <path d="M84 107L92 99L100 104L108 99L116 107L108 114L100 110L92 114Z" fill={INK} />
                <g className="kf-eye">
                  <circle cx={94} cy={106.5} r={2.6} fill="#fff" />
                  <circle cx={106} cy={106.5} r={2.6} fill="#fff" />
                </g>
              </g>
            )}
          </g>
        </g>
        {asleep && <Zzz x={146} y={62} />}
        {cheering && <Sparks cx={100} cy={96} spread={70} />}
      </svg>
    );
  }

  // ───────────── Steg 1–5: fuglen ─────────────
  const { cy, rx, ry } = SHAPE[stage];
  const top = cy - ry;
  const body = bodyPath(cy, rx, ry);
  const eyeY = cy - ry * 0.14;
  const eyeDx = rx * 0.37;
  const beakY = eyeY + 12;
  const hipY = cy + ry - 9;
  const footY = GROUND - 5;
  const legDx = rx * 0.3;
  const hasLegs = stage >= 2;
  const shoes = stage >= 3;
  const bandY = cy - ry * 0.56;
  const look: "open" | "closed" | "happy" = asleep ? "closed" : cheering ? "happy" : "open";

  const leg = (side: -1 | 1) => {
    const x = 100 + side * legDx;
    return (
      <g className={`kf-leg ${side < 0 ? "kf-leg-l" : "kf-leg-r"}`}>
        <line x1={x} y1={hipY} x2={x} y2={footY - 2} stroke="#F28B3C" strokeWidth={6.5} strokeLinecap="round" />
        {shoes ? (
          <g transform={`translate(${x + side * 3} ${footY})`}>
            <rect x={-12} y={-7} width={24} height={12} rx={6} fill="#FFFDF8" />
            <rect x={-12} y={1} width={24} height={5} rx={2.5} fill={stage === 5 ? "#F5C13C" : "#E7C08C"} />
            <path d={`M${-5 * side} -4Q0 1 ${6 * side} -3`} stroke="#FF8A4C" strokeWidth={2.6} fill="none" strokeLinecap="round" />
          </g>
        ) : (
          <path
            d={`M${x - 8} ${footY + 4}L${x} ${footY - 1}L${x + 8} ${footY + 4}M${x} ${footY - 1}L${x} ${footY + 5}`}
            stroke="#F28B3C"
            strokeWidth={4.6}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </g>
    );
  };

  // Vingen tegnes for venstre side; høyre side speiles.
  const sx = 100 - rx + 5;
  const sy = cy - ry * 0.06;
  const wingPath = `M${sx + 4} ${sy - 4}C${sx - 15} ${sy} ${sx - 18} ${sy + 24} ${sx - 6} ${sy + 33}C${sx + 3} ${sy + 26} ${sx + 9} ${sy + 12} ${sx + 4} ${sy - 4}Z`;
  const wing = (
    <g className="kf-wing">
      <path d={wingPath} fill="#0C8799" />
      <path d={`M${sx - 8} ${sy + 14}Q${sx - 4} ${sy + 20} ${sx - 5} ${sy + 28}`} stroke="#086A79" strokeWidth={2} fill="none" strokeLinecap="round" opacity={0.7} />
    </g>
  );

  const figure = (
    <>
      {/* kappe (bak alt annet) */}
      {stage === 5 && (
        <g className="kf-cape">
          <path
            d={`M${100 - rx * 0.6} ${cy - ry * 0.34}C${100 - rx - 12} ${cy} ${100 - rx - 26} ${cy + ry * 0.5} ${100 - rx - 20} ${cy + ry + 12}Q${100 - rx * 0.3} ${cy + ry - 2} 100 ${cy + ry + 10}Q${100 + rx * 0.3} ${cy + ry - 2} ${100 + rx + 18} ${cy + ry + 8}C${100 + rx + 24} ${cy + ry * 0.5} ${100 + rx + 10} ${cy} ${100 + rx * 0.6} ${cy - ry * 0.34}Z`}
            fill={url("cape")}
          />
        </g>
      )}

      {hasLegs && leg(-1)}
      {hasLegs && leg(1)}

      <g className="kf-squash">
        {/* stjert */}
        {hasLegs && (
          <g className="kf-tail">
            <path d={`M${100 - rx + 8} ${cy + ry * 0.42}q-17 -7 -24 5q11 -1 13 6q4 -7 13 -4Z`} fill="#076B7B" />
          </g>
        )}

        <path d={body} fill={url("body")} />
        <path d={body} fill={url("rim")} />
        <clipPath id={id("clip")}>
          <path d={body} />
        </clipPath>

        {/* lys mage */}
        <ellipse cx={100} cy={cy + ry * 0.42} rx={rx * 0.6} ry={ry * 0.44} fill="#FFF6E4" opacity={0.92} clipPath={url("clip")} />
        {/* høylys */}
        <ellipse cx={100 - rx * 0.42} cy={top + ry * 0.3} rx={rx * 0.22} ry={ry * 0.13} fill="#fff" opacity={0.5} transform={`rotate(-24 ${100 - rx * 0.42} ${top + ry * 0.3})`} />

        {/* dusk på hodet */}
        <g className="kf-tuft">
          <path d={`M100 ${top + 4}Q95 ${top - 9} 88 ${top - 11}`} stroke="#0C8799" strokeWidth={5} fill="none" strokeLinecap="round" />
          <path d={`M100 ${top + 4}Q100 ${top - 13} 103 ${top - 17}`} stroke="#12A0B3" strokeWidth={5} fill="none" strokeLinecap="round" />
          <path d={`M100 ${top + 4}Q107 ${top - 8} 114 ${top - 8}`} stroke="#0C8799" strokeWidth={5} fill="none" strokeLinecap="round" />
        </g>

        {/* kinn */}
        <ellipse cx={100 - rx * 0.66} cy={eyeY + 13} rx={6.5} ry={4.2} fill="#FF9F68" opacity={0.5} />
        <ellipse cx={100 + rx * 0.66} cy={eyeY + 13} rx={6.5} ry={4.2} fill="#FF9F68" opacity={0.5} />

        {/* øyne */}
        <Eye x={100 - eyeDx} y={eyeY} look={look} />
        <Eye x={100 + eyeDx} y={eyeY} look={look} />

        {/* nebb – åpent når kompisen jubler */}
        {cheering ? (
          <g>
            <g className="kf-beak-low">
              <path d={`M93.5 ${beakY}Q100 ${beakY + 13} 106.5 ${beakY}Z`} fill="#D9621C" />
              <ellipse cx={100} cy={beakY + 4.5} rx={2.6} ry={2} fill="#FF8FA0" />
            </g>
            <path d={`M92 ${beakY}Q100 ${beakY - 9} 108 ${beakY}Q100 ${beakY + 3} 92 ${beakY}Z`} fill={url("beak")} />
          </g>
        ) : (
          <path d={`M92.5 ${beakY - 1}Q100 ${beakY - 8} 107.5 ${beakY - 1}Q104 ${beakY + 7} 100 ${beakY + 8}Q96 ${beakY + 7} 92.5 ${beakY - 1}Z`} fill={url("beak")} />
        )}

        {/* pannebånd (steg 2–3) / gullbånd (steg 5) */}
        {(stage === 2 || stage === 3 || stage === 5) && (
          <>
            <g clipPath={url("clip")}>
              <path
                d={`M20 ${bandY + 5}Q100 ${bandY - 13} 180 ${bandY + 5}L180 ${bandY + 16}Q100 ${bandY - 2} 20 ${bandY + 16}Z`}
                fill={stage === 5 ? url("gold") : url("band")}
              />
              <path d={`M40 ${bandY + 4}Q100 ${bandY - 10} 160 ${bandY + 4}`} stroke="#fff" strokeWidth={1.6} fill="none" opacity={0.45} />
            </g>
            {stage === 5 ? (
              <path d={sparkle(100, bandY + 1, 6)} fill="#FFF6D0" />
            ) : (
              <g className="kf-ribbon">
                <path d={`M${100 + rx * 0.8} ${bandY + 8}q13 -3 19 6q-9 0 -15 3Z`} fill="#EE7A40" />
                <path d={`M${100 + rx * 0.8} ${bandY + 10}q11 6 12 17q-8 -5 -15 -9Z`} fill="#DC6730" />
                <circle cx={100 + rx * 0.8} cy={bandY + 9.5} r={3.6} fill="#F28B50" />
              </g>
            )}
          </>
        )}

        {/* visir (steg 4): tonet glass, øynene synes gjennom */}
        {stage === 4 && (
          <g clipPath={url("clip")}>
            <path
              d={`M20 ${eyeY - 14}Q100 ${eyeY - 25} 180 ${eyeY - 14}L180 ${eyeY + 12}Q100 ${eyeY + 21} 20 ${eyeY + 12}Z`}
              fill={url("visor")}
              opacity={0.6}
            />
            <path d={`M20 ${eyeY - 14}Q100 ${eyeY - 25} 180 ${eyeY - 14}`} stroke="#0B4753" strokeWidth={4} fill="none" />
            <path className="kf-glint" d={`M66 ${eyeY - 16}L80 ${eyeY - 19}L72 ${eyeY + 14}L58 ${eyeY + 13}Z`} fill="#fff" opacity={0.3} />
          </g>
        )}

        {/* medalje (steg 5) */}
        {stage === 5 && (
          <g className="kf-medal">
            <path d={`M88 ${cy + ry * 0.26}L100 ${cy + ry * 0.6}L112 ${cy + ry * 0.26}`} stroke="#D7263D" strokeWidth={6} fill="none" strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={100} cy={cy + ry * 0.66} r={10} fill={url("gold")} stroke="#B97A08" strokeWidth={1.4} />
            <path d={sparkle(100, cy + ry * 0.66, 5.5)} fill="#FFF6D0" />
          </g>
        )}

        {/* vinger – foran kroppen, så de synes når de løftes */}
        <g className="kf-wing-l">{wing}</g>
        <g transform="translate(200 0) scale(-1 1)">
          <g className="kf-wing-r">{wing}</g>
        </g>
      </g>

      {/* steg 1: fortsatt halvveis i skallet */}
      {stage === 1 && (
        <>
          <path
            d="M50 140L60 129L71 141L83 129L95 141L107 129L119 141L131 129L142 141L150 136C152 170 129 181 100 181C71 181 48 170 50 140Z"
            fill={url("shell")}
          />
          <circle cx={76} cy={160} r={7} fill="#62C9D9" opacity={0.7} />
          <circle cx={124} cy={156} r={6} fill="#FFB07E" opacity={0.85} />
          <circle cx={104} cy={170} r={4} fill="#62C9D9" opacity={0.6} />
          <g className="kf-cap">
            <path
              d={`M76 ${top + 12}L84 ${top + 4}L92 ${top + 12}L100 ${top + 3}L108 ${top + 12}L116 ${top + 4}L124 ${top + 12}C124 ${top - 10} 112 ${top - 20} 100 ${top - 20}C88 ${top - 20} 76 ${top - 10} 76 ${top + 12}Z`}
              fill={url("shell")}
            />
            <circle cx={92} cy={top - 6} r={4} fill="#FFB07E" opacity={0.85} />
            <circle cx={110} cy={top - 2} r={3} fill="#62C9D9" opacity={0.7} />
          </g>
        </>
      )}
    </>
  );

  return (
    <svg viewBox="0 0 200 200" width={size} height={size} className={cls} role="img" aria-label={alt}>
      {defs}
      <ellipse className="kf-shadow" cx={100} cy={184} rx={stage === 1 ? 46 : rx * 0.9} ry={7} fill="#0A3A42" opacity={0.16} />

      {/* vindlinjer (steg 4) */}
      {stage === 4 && (
        <g className="kf-wind" stroke="#7FD6E0" strokeWidth={4} strokeLinecap="round">
          <line x1={8} y1={76} x2={34} y2={76} />
          <line x1={2} y1={104} x2={36} y2={104} />
          <line x1={12} y1={132} x2={38} y2={132} />
        </g>
      )}

      <g className="kf-hop">{stage === 4 ? <g transform="rotate(5 100 180)">{figure}</g> : figure}</g>

      {/* glitter rundt legenden */}
      {stage === 5 && (
        <g className="kf-glitter" fill="#F5C13C">
          <path d={sparkle(30, 62, 8)} />
          <path d={sparkle(172, 46, 6.5)} />
          <path d={sparkle(168, 132, 5.5)} />
        </g>
      )}
      {asleep && <Zzz x={100 + rx * 0.7} y={top + 4} />}
      {cheering && <Sparks cx={100} cy={cy - 6} spread={rx + 30} />}
    </svg>
  );
}

/** Tre z-er som stiger og blekner. */
function Zzz({ x, y }: { x: number; y: number }) {
  const z = (dx: number, dy: number, s: number, i: number) => (
    <path
      className={`kf-z kf-z${i}`}
      d={`M${x + dx} ${y + dy}h${s}l${-s} ${s}h${s}`}
      stroke="#5BA8B5"
      strokeWidth={Math.max(2.2, s * 0.26)}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
  return (
    <g aria-hidden="true">
      {z(0, 0, 7, 1)}
      {z(10, -14, 9, 2)}
      {z(22, -31, 12, 3)}
    </g>
  );
}

/** Små gnister som spretter ut når kompisen jubler. */
function Sparks({ cx, cy, spread }: { cx: number; cy: number; spread: number }) {
  const pts: [number, number, string, number][] = [
    [-1, -0.55, "#F5C13C", 6],
    [1, -0.6, "#FF9F68", 5.5],
    [-0.92, 0.1, "#62C9D9", 4.5],
    [0.95, 0.05, "#F5C13C", 5],
    [-0.5, -1, "#FF9F68", 4.5],
    [0.5, -1.02, "#62C9D9", 5],
  ];
  return (
    <g aria-hidden="true">
      {pts.map(([dx, dy, color, r], i) => (
        <path key={i} className={`kf-spark kf-spark${i % 3}`} d={sparkle(cx + dx * spread, cy + dy * spread * 0.8, r)} fill={color} />
      ))}
    </g>
  );
}
