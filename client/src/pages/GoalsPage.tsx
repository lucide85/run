import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, EasyPaceData, Goal, GoalInput, GoalPreview, GoalsOverview, PlannedSession, Settings } from "../api/client";
import { PageTitle, Button, Card, Spinner } from "../components/ui";
import { PlanRoad, RoadFlag } from "../components/PlanRoad";
import { EasyPace } from "../components/EasyPace";
import { dateNo, dateShort } from "../lib/format";
import "./goals.css";

/**
 * Mål: alt du trener mot, samlet på ett sted.
 *
 * - «Veien videre» viser hva målene gjør med planen, uke for uke.
 * - Hvert mål har et kort som viser hvor langt du er kommet.
 * - Legg til, endre eller fjern et mål: du ser først hva som endres i planen,
 *   og ingenting lagres før du sier ja. Fullførte økter røres aldri.
 */

type Kind = "date" | "time" | "distance" | "habit";

const KINDS: { kind: Kind; icon: string; name: string; text: string }[] = [
  { kind: "date", icon: "fa-flag-checkered", name: "Løp på en dato", text: "Et løp eller en dag du vil være klar til. Planen teller bakover fra dagen." },
  { kind: "time", icon: "fa-stopwatch", name: "Tid på en distanse", text: "For eksempel 5 km under 25:00. Ingen sluttdato – nås når en tur viser det." },
  { kind: "distance", icon: "fa-road", name: "Løpe en distanse", text: "For eksempel 10 km uten stopp. Nås når en tur er lang nok." },
  { kind: "habit", icon: "fa-calendar-check", name: "Fast vane", text: "For eksempel 3 turer i uka. Følges opp uke for uke, uten å legge til trening." },
];
const KIND_LABEL: Record<string, string> = { default: "Stående mål", date: "Dato", time: "Tid", distance: "Distanse", habit: "Vane" };
const KIND_ICON: Record<string, string> = { default: "fa-arrow-trend-up", date: "fa-flag-checkered", time: "fa-stopwatch", distance: "fa-road", habit: "fa-calendar-check" };
const DIST_PRESETS = [
  { km: 5, label: "5 km" },
  { km: 10, label: "10 km" },
  { km: 21.1, label: "Halvmaraton" },
  { km: 42.2, label: "Maraton" },
];

const km = (n: number) => `${(Math.round(n * 10) / 10).toString().replace(".", ",")} km`;

/** 1500 → «25:00», 6300 → «1:45:00» */
function fmtTime(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
}

/** «25:00» → 1500, «1:45:00» → 6300, «25» → 1500 (minutter). Null hvis det ikke gir mening. */
function parseTime(text: string): number | null {
  const parts = text.trim().replace(/[.,]/g, ":").split(":").map((p) => p.trim());
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const n = parts.map(Number);
  const sec = n.length === 1 ? n[0] * 60 : n.length === 2 ? n[0] * 60 + n[1] : n[0] * 3600 + n[1] * 60 + n[2];
  return sec > 0 ? sec : null;
}

interface FormState {
  id: number | null; // null = nytt mål
  kind: Kind;
  title: string;
  date: string;
  distance: string;
  time: string;
  runsPerWeek: number;
  endDate: string;
  secondary: boolean;
  demoteGoalId: number | null;
}

const emptyForm = (kind: Kind): FormState => ({
  id: null,
  kind,
  title: "",
  date: "",
  distance: kind === "habit" ? "" : kind === "time" ? "5" : "10",
  time: "",
  runsPerWeek: 3,
  endDate: "",
  secondary: false,
  demoteGoalId: null,
});

const formFromGoal = (g: Goal): FormState => ({
  id: g.id,
  kind: g.kind as Kind,
  title: g.title,
  date: g.date ? g.date.slice(0, 10) : "",
  distance: g.distanceKm != null ? String(g.distanceKm).replace(".", ",") : "",
  time: g.targetTimeSec ? fmtTime(g.targetTimeSec) : "",
  runsPerWeek: g.runsPerWeek ?? 3,
  endDate: g.endDate ? g.endDate.slice(0, 10) : "",
  secondary: g.priority === "secondary",
  demoteGoalId: null,
});

/** Skjema → det API-et vil ha. Kaster en lesbar feil hvis noe mangler. */
function toInput(f: FormState): GoalInput {
  const distanceKm = f.distance.trim() ? Number(f.distance.replace(",", ".")) : NaN;
  const needDist = () => {
    if (!(distanceKm > 0)) throw new Error("Fyll inn en distanse i kilometer.");
  };
  const title = f.title.trim() || undefined;
  if (f.kind === "date") {
    if (!f.date) throw new Error("Velg datoen for målet.");
    needDist();
    const t = f.time.trim() ? parseTime(f.time) : null;
    if (f.time.trim() && t == null) throw new Error("Skriv måltiden som minutter:sekunder, for eksempel 55:00.");
    return { kind: "date", title, date: f.date, distanceKm, targetTimeSec: t ?? undefined, priority: f.secondary ? "secondary" : "main" };
  }
  if (f.kind === "time") {
    needDist();
    const t = parseTime(f.time);
    if (t == null) throw new Error("Skriv måltiden som minutter:sekunder, for eksempel 25:00.");
    return { kind: "time", title, distanceKm, targetTimeSec: t };
  }
  if (f.kind === "distance") {
    needDist();
    return { kind: "distance", title, distanceKm };
  }
  return { kind: "habit", title, runsPerWeek: f.runsPerWeek, endDate: f.endDate || undefined };
}

type Pending =
  | { action: "add" | "update"; form: FormState; data: GoalPreview }
  | { action: "remove"; goal: Goal; data: GoalPreview };

export default function GoalsPage() {
  const navigate = useNavigate();
  const [ov, setOv] = useState<GoalsOverview | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [sessions, setSessions] = useState<PlannedSession[]>([]);
  // Poengtavla for det stående målet: undefined = henter, null = kunne ikke hentes
  const [easy, setEasy] = useState<EasyPaceData | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const roadRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  async function load() {
    try {
      const [o, s, p] = await Promise.all([api.goals(), api.settings(), api.sessions()]);
      setOv(o);
      setSettings(s);
      setSessions(p);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    load();
    // Figuren er et tillegg – siden skal vises selv om den feiler
    api.easyPace().then(setEasy, () => setEasy(null));
  }, []);

  const active = useMemo(() => (ov?.goals ?? []).filter((g) => g.status === "active"), [ov]);
  const done = useMemo(() => (ov?.goals ?? []).filter((g) => g.status === "done"), [ov]);

  function openForm(f: FormState) {
    setPending(null);
    setSaved(null);
    setFormError(null);
    setForm(f);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  // Vis hva som endres. Lagrer ingenting.
  async function preview(f: FormState) {
    setFormError(null);
    let goal: GoalInput;
    try {
      goal = toInput(f);
    } catch (e) {
      setFormError((e as Error).message);
      return;
    }
    setBusy(true);
    try {
      const data = await api.goalPreview({
        action: f.id == null ? "add" : "update",
        id: f.id ?? undefined,
        goal,
        demoteGoalId: f.demoteGoalId ?? undefined,
      });
      setForm(f);
      setPending({ action: f.id == null ? "add" : "update", form: f, data });
      requestAnimationFrame(() => roadRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function previewRemove(g: Goal) {
    setSaved(null);
    setForm(null);
    setBusy(true);
    try {
      setPending({ action: "remove", goal: g, data: await api.goalPreview({ action: "remove", id: g.id }) });
      requestAnimationFrame(() => roadRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Brukeren har sagt ja
  async function confirm() {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.action === "remove") {
        await api.goalRemove(pending.goal.id);
      } else {
        const body = { goal: toInput(pending.form), demoteGoalId: pending.form.demoteGoalId ?? undefined };
        if (pending.action === "add") await api.goalAdd(body);
        else await api.goalUpdate(pending.form.id!, body);
      }
      setSaved(pending.data.summary);
      setPending(null);
      setForm(null);
      await load();
    } catch (e) {
      alert(`Kunne ikke lagre: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  if (error && !ov)
    return (
      <>
        <PageTitle title="Mål" />
        <Card>
          <p style={{ marginTop: 0 }}>Kunne ikke hente målene: {error}</p>
          <Button onClick={load}>
            <i className="fa-solid fa-arrows-rotate" />
            Prøv igjen
          </Button>
        </Card>
      </>
    );
  if (!ov || !settings) return <Spinner />;

  // Flaggene i figuren: aktive mål med dato – pluss/minus det som er under vurdering
  const flags: RoadFlag[] = active
    .filter((g) => g.kind === "date" && g.date)
    .filter((g) => !(pending?.action === "remove" && pending.goal.id === g.id))
    .filter((g) => !(pending && pending.action !== "remove" && pending.form.id === g.id))
    .map((g) => ({
      title: g.title,
      date: g.date!,
      secondary: g.priority === "secondary" || (pending && pending.action !== "remove" && pending.form.demoteGoalId === g.id) || false,
    }));
  if (pending && pending.action !== "remove" && pending.form.kind === "date" && pending.form.date) {
    flags.push({ title: pending.form.title.trim() || `${pending.form.distance} km`, date: pending.form.date, secondary: pending.form.secondary });
  }

  const steering = ov.steering;
  const conflict = pending && pending.action !== "remove" ? pending.data.conflict : null;

  return (
    <>
      <PageTitle
        title="Mål"
        subtitle="Det du trener mot – og hva det gjør med planen"
        action={
          !form && (
            <Button onClick={() => openForm(emptyForm("date"))}>
              <i className="fa-solid fa-plus" />
              Nytt mål
            </Button>
          )
        }
      />

      {saved && (
        <div className="goal-saved fadein" role="status">
          <i className="fa-solid fa-circle-check" />
          <span>
            <b>Lagret.</b> {saved}
          </span>
          <button className="goal-x" onClick={() => setSaved(null)} aria-label="Lukk">
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
      )}

      {/* ───────── Skjema: nytt mål / endre mål ───────── */}
      {form && (
        <div className="card mb18 goal-form fadein" ref={formRef}>
          <div className="card-head">
            <h3>{form.id == null ? "Nytt mål" : `Endre «${active.find((g) => g.id === form.id)?.title ?? "målet"}»`}</h3>
            <span
              className="link"
              onClick={() => {
                setForm(null);
                setPending(null);
              }}
            >
              Lukk
            </span>
          </div>
          <div className="card-body">
            {form.id == null && (
              <>
                <div className="sec-label" style={{ marginBottom: 8 }}>Hva slags mål?</div>
                <div className="goal-kinds" role="radiogroup" aria-label="Hva slags mål">
                  {KINDS.map((k) => (
                    <button
                      key={k.kind}
                      type="button"
                      role="radio"
                      aria-checked={form.kind === k.kind}
                      className={`goal-kind ${form.kind === k.kind ? "on" : ""}`}
                      onClick={() => {
                        setPending(null);
                        setFormError(null);
                        setForm({ ...emptyForm(k.kind), title: form.title });
                      }}
                    >
                      <i className={`fa-solid ${k.icon}`} />
                      <b>{k.name}</b>
                      <span>{k.text}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="goal-fields">
              {form.kind === "date" && (
                <div className="field">
                  <label htmlFor="g-date">Dato</label>
                  <input id="g-date" className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                </div>
              )}
              {form.kind !== "habit" && (
                <div className="field">
                  <label htmlFor="g-dist">Distanse (km)</label>
                  <input
                    id="g-dist"
                    className="input"
                    inputMode="decimal"
                    value={form.distance}
                    onChange={(e) => setForm({ ...form, distance: e.target.value })}
                    placeholder="10"
                  />
                  <div className="goal-presets">
                    {DIST_PRESETS.map((p) => (
                      <button
                        key={p.km}
                        type="button"
                        className={`goal-preset ${Number(form.distance.replace(",", ".")) === p.km ? "on" : ""}`}
                        onClick={() => setForm({ ...form, distance: String(p.km).replace(".", ",") })}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {(form.kind === "time" || form.kind === "date") && (
                <div className="field">
                  <label htmlFor="g-time">{form.kind === "time" ? "Måltid" : "Måltid (valgfritt)"}</label>
                  <input
                    id="g-time"
                    className="input"
                    inputMode="numeric"
                    value={form.time}
                    onChange={(e) => setForm({ ...form, time: e.target.value })}
                    placeholder={form.kind === "time" ? "25:00" : "55:00"}
                  />
                  <div className="goal-hint">Minutter:sekunder, eller timer:minutter:sekunder</div>
                </div>
              )}
              {form.kind === "habit" && (
                <>
                  <div className="field">
                    <label id="g-runs-label">Turer i uka</label>
                    <div className="goal-stepper" role="group" aria-labelledby="g-runs-label">
                      <button type="button" onClick={() => setForm({ ...form, runsPerWeek: Math.max(1, form.runsPerWeek - 1) })} aria-label="Færre">
                        <i className="fa-solid fa-minus" />
                      </button>
                      <b className="tnum">{form.runsPerWeek}</b>
                      <button type="button" onClick={() => setForm({ ...form, runsPerWeek: Math.min(14, form.runsPerWeek + 1) })} aria-label="Flere">
                        <i className="fa-solid fa-plus" />
                      </button>
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="g-end">Til og med (valgfritt)</label>
                    <input id="g-end" className="input" type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
                    <div className="goal-hint">Uten dato gjelder vanen til du fjerner den</div>
                  </div>
                </>
              )}
              <div className="field">
                <label htmlFor="g-title">Navn (valgfritt)</label>
                <input
                  id="g-title"
                  className="input"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder={
                    form.kind === "date" ? "F.eks. Sentrumsløpet" : form.kind === "time" ? "F.eks. 5 km under 25" : form.kind === "distance" ? "F.eks. Min første mil" : "F.eks. Tre turer i uka"
                  }
                />
              </div>
            </div>

            {formError && (
              <div className="goal-error" role="alert">
                <i className="fa-solid fa-triangle-exclamation" />
                {formError}
              </div>
            )}

            <div className="flex gap8 items-center" style={{ marginTop: 16, flexWrap: "wrap" }}>
              <Button onClick={() => preview({ ...form, demoteGoalId: null, secondary: form.id == null ? false : form.secondary })} disabled={busy}>
                <i className="fa-solid fa-eye" />
                {busy && !pending ? "Regner…" : "Vis hva som endres"}
              </Button>
              <span className="muted" style={{ fontSize: 13 }}>Ingenting lagres før du sier ja.</span>
            </div>
          </div>
        </div>
      )}

      {/* ───────── Veien videre (og bekreftelsen) ───────── */}
      <div className={`card mb18 ${pending ? "goal-pending" : ""}`} ref={roadRef} style={{ scrollMarginTop: 12 }}>
        <div className="card-head">
          <h3>{pending ? "Slik blir planen" : "Veien videre"}</h3>
          {!pending && (
            <span className="muted" style={{ fontSize: 13, fontWeight: 600 }}>
              Styrer nå: {steering.title} · {steering.phaseName}
            </span>
          )}
        </div>
        <div className="card-body">
          <PlanRoad weeks={pending ? pending.data.proposed : ov.weeks} from={pending ? pending.data.current : null} past={ov.past} flags={flags} />

          {!pending && ov.warnings.length > 0 && (
            <div style={{ marginTop: 10 }}>
              {ov.warnings.map((w) => (
                <div key={w} className="goal-warn">
                  <i className="fa-solid fa-triangle-exclamation" />
                  {w}
                </div>
              ))}
            </div>
          )}

          {pending && (
            <div className="goal-confirm fadein">
              <div className="sec-label" style={{ marginBottom: 6 }}>Dette endres</div>
              <div className="goal-summary">{pending.data.summary}</div>
              <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
                {pending.data.changedWeeks === 0
                  ? "Ingen økter byttes ut."
                  : `${pending.data.sessionsRemoved} kommende økter byttes ut med ${pending.data.sessionsAdded} nye.`}{" "}
                Fullførte økter røres ikke.
              </div>
              {/* Når brukeren må velge hovedmål, sier valget under det samme som advarselen */}
              {pending.data.warnings
                .filter((w) => !(conflict && w.includes("ligger tett")))
                .map((w) => (
                  <div key={w} className="goal-warn">
                    <i className="fa-solid fa-triangle-exclamation" />
                    {w}
                  </div>
                ))}

              {conflict && pending.action !== "remove" && (
                <div className="goal-conflict">
                  <b>{conflict.error}</b>
                  <div className="flex gap8" style={{ marginTop: 10, flexWrap: "wrap" }}>
                    <Button variant="soft" size="sm" onClick={() => preview({ ...pending.form, secondary: false, demoteGoalId: conflict.conflictWith[0].id })} disabled={busy}>
                      «{pending.form.title.trim() || "Det nye målet"}» er hovedmålet
                    </Button>
                    <Button variant="soft" size="sm" onClick={() => preview({ ...pending.form, secondary: true, demoteGoalId: null })} disabled={busy}>
                      «{conflict.conflictWith[0].title}» er hovedmålet
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex gap8" style={{ marginTop: 14, flexWrap: "wrap" }}>
                <Button onClick={confirm} disabled={busy || !!conflict}>
                  <i className="fa-solid fa-check" />
                  {pending.action === "remove" ? "Ja, fjern målet" : pending.action === "add" ? "Ja, legg til målet" : "Ja, lagre endringen"}
                </Button>
                <Button variant="ghost" onClick={() => setPending(null)} disabled={busy}>
                  Avbryt
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ───────── Målene ───────── */}
      <div className="sec-label" style={{ margin: "6px 0 12px" }}>Målene dine</div>
      <div className="goal-grid">
        {active.map((g) => (
          <GoalCard
            key={g.id}
            goal={g}
            ov={ov}
            settings={settings}
            sessions={sessions}
            easy={easy}
            steering={steering.goalId === g.id}
            busy={busy}
            onEdit={() => openForm(formFromGoal(g))}
            onRemove={() => previewRemove(g)}
            onOpenWorkout={(id) => navigate(`/okter/${id}`)}
          />
        ))}
      </div>

      {!form && (
        <>
          <div className="sec-label" style={{ margin: "22px 0 12px" }}>Legg til et mål</div>
          <div className="goal-kinds">
            {KINDS.map((k) => (
              <button key={k.kind} type="button" className="goal-kind" onClick={() => openForm(emptyForm(k.kind))}>
                <i className={`fa-solid ${k.icon}`} />
                <b>{k.name}</b>
                <span>{k.text}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {done.length > 0 && (
        <>
          <div className="sec-label" style={{ margin: "26px 0 12px" }}>Tidligere mål</div>
          <div className="card">
            <div className="card-body" style={{ paddingTop: 8, paddingBottom: 8 }}>
              {done.map((g) => (
                <div key={g.id} className="goal-done">
                  <i className="fa-solid fa-circle-check" />
                  <b>{g.title}</b>
                  <span className="muted">
                    {KIND_LABEL[g.kind]}
                    {g.completedAt || g.date ? ` · ${dateNo((g.completedAt ?? g.date)!)}` : ""}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}

/* ───────────────────────── Ett mål ───────────────────────── */

function GoalCard({
  goal: g,
  ov,
  settings,
  sessions,
  easy,
  steering,
  busy,
  onEdit,
  onRemove,
  onOpenWorkout,
}: {
  goal: Goal;
  ov: GoalsOverview;
  settings: Settings;
  sessions: PlannedSession[];
  easy: EasyPaceData | null | undefined;
  steering: boolean;
  busy: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onOpenWorkout: (id: number) => void;
}) {
  const tag =
    g.kind === "default"
      ? steering
        ? "Styrer planen nå"
        : "Tar over igjen etter neste mål"
      : g.kind === "date"
        ? g.priority === "secondary"
          ? "Delmål – løpes som en hard økt"
          : steering
            ? "Styrer planen nå"
            : "Venter på tur"
        : g.kind === "habit"
          ? "Følges opp"
          : "Følges opp ved hver tur";

  return (
    <div className={`card goal-card ${steering ? "steer" : ""} ${g.kind === "default" ? "wide" : ""}`}>
      <div className="goal-top">
        <div className={`goal-ico k-${g.kind}`}>
          <i className={`fa-solid ${KIND_ICON[g.kind]}`} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="goal-title">{g.title}</div>
          <div className="goal-meta">
            {KIND_LABEL[g.kind]} · {tag}
          </div>
        </div>
      </div>

      <div className="goal-body">
        {g.kind === "default" && <DefaultBody g={g} ov={ov} settings={settings} sessions={sessions} easy={easy} onOpenWorkout={onOpenWorkout} />}
        {g.kind === "date" && <DateBody g={g} ov={ov} />}
        {g.kind === "time" && <BestBody g={g} onOpenWorkout={onOpenWorkout} />}
        {g.kind === "distance" && <BestBody g={g} onOpenWorkout={onOpenWorkout} />}
        {g.kind === "habit" && <HabitBody g={g} />}
      </div>

      {g.kind !== "default" ? (
        <div className="goal-actions">
          <button onClick={onEdit} disabled={busy}>
            <i className="fa-solid fa-pen" /> Endre
          </button>
          <button onClick={onRemove} disabled={busy}>
            <i className="fa-regular fa-trash-can" /> Fjern
          </button>
        </div>
      ) : (
        <div className="goal-actions muted" style={{ fontSize: 12.5 }}>
          Dette målet står alltid. Planen faller tilbake hit når andre mål er nådd.
        </div>
      )}
    </div>
  );
}

function Big({ value, unit, label }: { value: string; unit?: string; label: string }) {
  return (
    <div className="goal-big">
      <div className="tnum">
        {value}
        {unit && <small> {unit}</small>}
      </div>
      <span>{label}</span>
    </div>
  );
}

function Meter({ pct, label }: { pct: number; label: string }) {
  const p = Math.max(0, Math.min(1, pct));
  return (
    <div className="goal-meter" role="img" aria-label={label}>
      <div className="goal-meter-fill" style={{ width: `${p * 100}%` }} />
    </div>
  );
}

/** Det stående målet: «Blir jeg bedre?» som poengtavle, og blokka, gjennomføringen og testene ved siden av. */
function DefaultBody({
  g,
  ov,
  settings,
  sessions,
  easy,
  onOpenWorkout,
}: {
  g: Goal;
  ov: GoalsOverview;
  settings: Settings;
  sessions: PlannedSession[];
  easy: EasyPaceData | null | undefined;
  onOpenWorkout: (id: number) => void;
}) {
  const focus = settings.focus;
  // Planlagte økter de siste fire ukene (til og med i dag) som er fullført
  const end = new Date(new Date().toDateString()).getTime() + 86_400_000;
  const due = sessions.filter((s) => {
    const t = new Date(s.date).getTime();
    return t < end && t >= end - 28 * 86_400_000;
  });
  const completed = due.filter((s) => s.status === "completed").length;
  // Delmål ligger også som «test» i planen – her gjelder bare de egentlige testene
  const nextTest = ov.weeks.flatMap((w) => w.sessions).find((s) => s.type === "test" && /km-test$/.test(s.title));
  const lt = g.lastTest;
  return (
    <div className="goal-split">
      <div className="goal-split-main">
        <div className="sec-label" style={{ marginBottom: 8 }}>Blir jeg bedre?</div>
        {easy ? (
          <EasyPace data={easy} nextTest={nextTest?.date ?? null} onOpenWorkout={onOpenWorkout} />
        ) : easy === null ? (
          <div className="muted" style={{ fontSize: 13.5 }}>Kunne ikke hente tempo ved rolig puls akkurat nå.</div>
        ) : (
          <Spinner />
        )}
      </div>
      <div className="goal-split-side">
      <div className="goal-bigs">
        <Big value={focus?.blockWeek != null ? String(focus.blockWeek) : "–"} unit="/ 4" label={focus?.lightWeek ? "uke i blokka – lett uke" : "uke i blokka"} />
        <Big value={due.length ? `${completed}` : "–"} unit={due.length ? `/ ${due.length}` : undefined} label="økter fullført siste 4 uker" />
      </div>
      {due.length > 0 && <Meter pct={completed / due.length} label={`${completed} av ${due.length} økter fullført`} />}
      <div className="goal-line">
        <i className="fa-solid fa-stopwatch" />
        {lt ? (
          <span>
            Siste test{lt.distanceKm ? ` (${km(lt.distanceKm)})` : ""}: <b className="tnum">{lt.sec ? fmtTime(lt.sec) : "løpt"}</b> · {dateShort(lt.date)}
            {lt.workoutId != null && (
              <button className="goal-linkbtn" onClick={() => onOpenWorkout(lt.workoutId!)}>
                Se turen
              </button>
            )}
          </span>
        ) : (
          <span>Ingen test løpt ennå.</span>
        )}
      </div>
      <div className="goal-line">
        <i className="fa-regular fa-calendar" />
        <span>{nextTest ? `Neste test: ${dateNo(nextTest.date)}` : "Tester legges i lette uker, omtrent hver åttende uke."}</span>
      </div>
      </div>
    </div>
  );
}

/** Mål med dato: nedtelling og fasene fram mot dagen. */
function DateBody({ g, ov }: { g: Goal; ov: GoalsOverview }) {
  const today = new Date(new Date().toDateString()).getTime();
  const day = new Date(g.date!.slice(0, 10) + "T00:00:00").getTime();
  const daysLeft = Math.round((day - today) / 86_400_000);
  const spans = ov.spans.filter((s) => s.goalId === g.id && s.phaseKey !== "recovery" && s.phaseKey !== "default");
  const t0 = spans.length ? new Date(spans[0].from).getTime() : 0;
  const t1 = spans.length ? new Date(spans[spans.length - 1].to).getTime() + 86_400_000 : 0;
  const now = Date.now();
  const nowSpan = spans.find((s) => new Date(s.from).getTime() <= now && now < new Date(s.to).getTime() + 86_400_000);
  const merged: { key: string; name: string; from: string; to: string }[] = [];
  for (const s of spans) {
    const key = s.phaseKey === "race" ? "taper" : s.phaseKey;
    const last = merged[merged.length - 1];
    if (last && last.key === key) last.to = s.to;
    else merged.push({ key, name: s.phaseName, from: s.from, to: s.to });
  }
  return (
    <>
      <div className="goal-bigs">
        <Big value={daysLeft <= 0 ? "I dag" : String(daysLeft)} unit={daysLeft <= 0 ? undefined : daysLeft === 1 ? "dag igjen" : "dager igjen"} label={dateNo(g.date!)} />
        <Big value={g.distanceKm != null ? km(g.distanceKm).replace(" km", "") : "–"} unit="km" label={g.targetTimeSec ? `måltid ${fmtTime(g.targetTimeSec)}` : "distanse"} />
      </div>
      {g.priority === "main" && merged.length > 0 && t1 > t0 && (
        <>
          <div className="goal-phases" role="img" aria-label={`Fasene fram mot målet: ${merged.map((m) => m.name).join(", ")}`}>
            {merged.map((m) => {
              const w = (new Date(m.to).getTime() + 86_400_000 - new Date(m.from).getTime()) / (t1 - t0);
              return (
                <div key={m.key + m.from} className={`goal-phase p-${m.key}`} style={{ flexGrow: w, flexBasis: 0 }} title={`${m.name}: ${dateShort(m.from)} – ${dateShort(m.to)}`}>
                  {w > 0.24 && <span>{m.name}</span>}
                </div>
              );
            })}
            {now >= t0 && now <= t1 && <div className="goal-now" style={{ left: `${((now - t0) / (t1 - t0)) * 100}%` }} />}
          </div>
          <div className="goal-line">
            <i className="fa-solid fa-location-dot" />
            <span>
              {nowSpan ? (
                <>
                  Du er i <b>{nowSpan.phaseName.toLowerCase()}</b>.
                </>
              ) : (
                <>
                  {merged[0].name} starter <b>{dateShort(merged[0].from).replace(/\.$/, "")}</b>. Fram til da: grunntrening.
                </>
              )}{" "}
              {merged.find((m) => m.key === "taper") && <>Nedtrapping fra {dateShort(merged.find((m) => m.key === "taper")!.from).replace(/\.$/, "")}.</>}
            </span>
          </div>
        </>
      )}
      {g.priority === "secondary" && (
        <div className="goal-line">
          <i className="fa-solid fa-circle-info" />
          <span>Legges inn som en hard økt på dagen. Planen styres av hovedmålet.</span>
        </div>
      )}
    </>
  );
}

/** Tids- og distansemål: beste så langt mot målet. */
function BestBody({ g, onOpenWorkout }: { g: Goal; onOpenWorkout: (id: number) => void }) {
  const b = g.best;
  const isTime = g.kind === "time";
  const target = isTime ? g.targetTimeSec ?? 0 : g.distanceKm ?? 0;
  const best = b?.best ?? null;
  const pct = best == null || !target ? 0 : isTime ? target / best : best / target;
  const gap = best == null ? null : isTime ? best - target : target - best;
  const months = b ? Math.round(b.windowDays / 30) : 3;
  return (
    <>
      <div className="goal-bigs">
        <Big value={isTime ? fmtTime(target) : km(target).replace(" km", "")} unit={isTime ? undefined : "km"} label={isTime ? `mål på ${km(g.distanceKm ?? 0)}` : "mål, uten stopp"} />
        <Big
          value={best == null ? "–" : isTime ? fmtTime(best) : km(best).replace(" km", "")}
          unit={best == null || isTime ? undefined : "km"}
          label={isTime ? `beste siste ${months} md.` : `lengste tur siste ${months} md.`}
        />
      </div>
      <Meter pct={pct} label={best == null ? "Ingen tur å vise til ennå" : `${Math.round(Math.min(1, pct) * 100)} % av målet`} />
      <div className="goal-line">
        <i className={`fa-solid ${gap != null && gap <= 0 ? "fa-circle-check" : "fa-arrow-right"}`} />
        {best == null ? (
          <span>{isTime ? `Ingen tur på minst ${km(g.distanceKm ?? 0)} ennå. Den første gir deg et utgangspunkt.` : "Ingen løpeturer å vise til ennå."}</span>
        ) : gap != null && gap > 0 ? (
          <span>
            <b className="tnum">{isTime ? fmtTime(gap) : km(gap)}</b> igjen{isTime ? ` · du holder ${Math.round(pct * 100)} % av farten som trengs` : ""}
            {b?.bestDate && ` · ${dateShort(b.bestDate)}`}
            {b?.workoutId != null && (
              <button className="goal-linkbtn" onClick={() => onOpenWorkout(b.workoutId!)}>
                Se turen
              </button>
            )}
          </span>
        ) : (
          <span>Du har vist at du klarer det. Målet krysses av når en ny tur bekrefter det.</span>
        )}
      </div>
    </>
  );
}

/** Vanemål: én kolonne per uke, én prikk per tur. Fylt er løpt. */
function HabitBody({ g }: { g: Goal }) {
  const p = g.progress;
  const target = g.runsPerWeek ?? 1;
  const weeks = p?.perWeek ?? [];
  const rows = Math.min(7, Math.max(target, ...weeks.map((w) => w.runs), 1));
  return (
    <>
      <div className="goal-bigs">
        <Big value={String(p?.thisWeek ?? 0)} unit={`/ ${target}`} label="turer denne uka" />
        <Big value={p && p.weeks > 0 ? String(p.hit) : "–"} unit={p && p.weeks > 0 ? `/ ${p.weeks}` : undefined} label={p && p.weeks > 0 ? "uker i mål" : "første uke pågår"} />
      </div>
      <div
        className="goal-dots"
        role="img"
        aria-label={weeks.map((w) => `Uke fra ${dateShort(w.monday)}: ${w.runs} av ${target}`).join(". ")}
      >
        {weeks.map((w, wi) => (
          <div key={w.monday} className={`goal-dotcol ${w.current ? "cur" : ""} ${w.runs >= target ? "hit" : ""}`} title={`Uke fra ${dateShort(w.monday)}: ${w.runs} av ${target}`}>
            {Array.from({ length: rows }, (_, r) => {
              const slot = rows - r; // 1 nederst
              const filled = slot <= w.runs;
              const wanted = slot <= target;
              return <i key={r} className={filled ? "on" : wanted ? "" : "none"} style={filled ? { animationDelay: `${wi * 45 + slot * 40}ms` } : undefined} />;
            })}
          </div>
        ))}
      </div>
      <div className="goal-line">
        <i className="fa-regular fa-calendar" />
        <span>{g.endDate ? `Gjelder til og med ${dateNo(g.endDate)}.` : "Gjelder til du fjerner den."} Legger ikke til trening i planen.</span>
      </div>
    </>
  );
}
