import { Router } from "express";
import type { Goal } from "@prisma/client";
import { prisma } from "../db.js";
import { currentUser } from "../auth.js";
import { ah } from "../lib/http.js";
import { osloDay } from "../lib/dates.js";
import {
  bestProgress,
  closeMainGoals,
  ensureUserGoals,
  habitProgress,
  lastTest,
  listGoals,
  pastWeeks,
  parseGoalInput,
  toEngineGoal,
  type GoalInput,
} from "../services/goals.js";
import { planOutline, previewGoals, replanFromToday } from "../services/planner.js";
import { easyPaceSeries } from "../services/easyPace.js";
import type { EngineGoal } from "../engine/types.js";

export const goalsRouter = Router();

/** Send ValidationError som 400 med meldingen; alt annet går til feilhåndteringen. */
function validation(e: unknown): string | null {
  return e instanceof Error && e.name === "ValidationError" ? e.message : null;
}

function conflictPayload(others: Goal[]) {
  return {
    error:
      others.length === 1
        ? `«${others[0].title}» ligger tett på denne datoen. Velg hvilket som er hovedmålet – det andre blir et delmål (en hard økt).`
        : "Flere hovedmål ligger tett på denne datoen. Velg hvilket som er hovedmålet.",
    conflictWith: others.map((g) => ({ id: g.id, title: g.title, date: g.date })),
  };
}

// Alle mål, hva som styrer planen nå, og veien videre (fire uker i detalj + skisse)
goalsRouter.get("/", ah(async (req, res) => {
  const user = await currentUser(req);
  await ensureUserGoals(user);
  const goals = await listGoals(user.id);
  const outline = await planOutline(user);
  // Hvert aktivt mål får med seg hvor langt brukeren er kommet
  const withProgress = await Promise.all(
    goals.map(async (g) => {
      if (g.status !== "active") return g;
      if (g.kind === "habit") return { ...g, progress: await habitProgress(g) };
      if (g.kind === "distance" || g.kind === "time") return { ...g, best: await bestProgress(g) };
      if (g.kind === "default") return { ...g, lastTest: await lastTest(user.id) };
      return g;
    })
  );
  res.json({ goals: withProgress, ...outline, past: await pastWeeks(user.id) });
}));

// «Blir jeg bedre?»: tempo ved rolig puls tur for tur, og testene som er løpt
goalsRouter.get("/easy-pace", ah(async (req, res) => {
  const user = await currentUser(req);
  res.json(await easyPaceSeries(user));
}));

/** Målene slik de blir hvis endringen gjennomføres – brukes av forhåndsvisningen. */
async function goalsAfter(
  userId: number,
  body: { action?: string; id?: number; goal?: unknown; demoteGoalId?: number },
  today: string
): Promise<{ goals: EngineGoal[]; verb: "add" | "update" | "remove"; changed: EngineGoal; input?: GoalInput; target?: Goal }> {
  const current = await prisma.goal.findMany({ where: { userId } });
  const engine = current.map(toEngineGoal);
  const demote = (list: EngineGoal[]) =>
    body.demoteGoalId ? list.map((g) => (g.id === body.demoteGoalId ? { ...g, priority: "secondary" as const } : g)) : list;
  const fromInput = (id: number, i: GoalInput): EngineGoal => ({
    id,
    kind: i.kind,
    title: i.title,
    date: i.date ? i.date.toISOString().slice(0, 10) : null,
    distanceKm: i.distanceKm,
    targetTimeSec: i.targetTimeSec,
    priority: i.priority,
    status: "active",
  });
  const notFound = () => {
    const e = new Error("Fant ikke målet.");
    e.name = "ValidationError";
    return e;
  };

  if (body.action === "remove") {
    const target = current.find((g) => g.id === Number(body.id));
    if (!target) throw notFound();
    if (target.kind === "default") {
      const e = new Error("Det stående målet kan ikke fjernes.");
      e.name = "ValidationError";
      throw e;
    }
    return { goals: engine.filter((g) => g.id !== target.id), verb: "remove", changed: toEngineGoal(target), target };
  }
  const input = parseGoalInput(body.goal, today);
  if (body.action === "update") {
    const target = current.find((g) => g.id === Number(body.id));
    if (!target || target.kind === "default") throw notFound();
    const changed = fromInput(target.id, input);
    return { goals: demote(engine.map((g) => (g.id === target.id ? changed : g))), verb: "update", changed, input, target };
  }
  const changed = fromInput(-1, input); // foreløpig id – målet er ikke lagret
  return { goals: demote([...engine, changed]), verb: "add", changed, input };
}

// Vis hva som vil endre seg. Lagrer ingenting.
goalsRouter.post("/preview", ah(async (req, res) => {
  const user = await currentUser(req);
  const today = osloDay(new Date());
  try {
    await ensureUserGoals(user, today);
    const after = await goalsAfter(user.id, req.body ?? {}, today);
    const preview = await previewGoals(user, after.goals, { verb: after.verb, goal: after.changed }, today);
    let conflict: ReturnType<typeof conflictPayload> | null = null;
    if (after.input?.kind === "date" && after.input.priority === "main" && after.input.date) {
      const others = (await closeMainGoals(user.id, after.input.date, after.target?.id)).filter((g) => g.id !== Number(req.body?.demoteGoalId));
      if (others.length) conflict = conflictPayload(others);
    }
    res.json({ ...preview, conflict });
  } catch (e) {
    const msg = validation(e);
    if (!msg) throw e;
    res.status(400).json({ error: msg });
  }
}));

// Legg til et mål. Dette ER ja-et: målet lagres og den kommende planen byttes ut.
goalsRouter.post("/", ah(async (req, res) => {
  const user = await currentUser(req);
  const today = osloDay(new Date());
  try {
    await ensureUserGoals(user, today);
    const input = parseGoalInput(req.body?.goal, today);
    const demoteGoalId = Number(req.body?.demoteGoalId) || null;
    if (input.kind === "date" && input.priority === "main" && input.date) {
      const others = (await closeMainGoals(user.id, input.date)).filter((g) => g.id !== demoteGoalId);
      if (others.length) return res.status(409).json(conflictPayload(others));
    }
    if (demoteGoalId) await prisma.goal.updateMany({ where: { id: demoteGoalId, userId: user.id, kind: "date" }, data: { priority: "secondary" } });
    const goal = await prisma.goal.create({ data: { userId: user.id, ...input } });
    const { created, removed, plan } = await replanFromToday(user.id, today);
    res.json({ goal, created, removed, warnings: plan.warnings });
  } catch (e) {
    const msg = validation(e);
    if (!msg) throw e;
    res.status(400).json({ error: msg });
  }
}));

// Endre et mål (og bytt ut den kommende planen)
goalsRouter.patch("/:id", ah(async (req, res) => {
  const user = await currentUser(req);
  const today = osloDay(new Date());
  const id = Number(req.params.id);
  const target = await prisma.goal.findFirst({ where: { id, userId: user.id } });
  if (!target) return res.status(404).json({ error: "Ikke funnet" });
  if (target.kind === "default") return res.status(400).json({ error: "Det stående målet kan ikke endres." });
  try {
    const input = parseGoalInput(req.body?.goal, today);
    const demoteGoalId = Number(req.body?.demoteGoalId) || null;
    if (input.kind === "date" && input.priority === "main" && input.date) {
      const others = (await closeMainGoals(user.id, input.date, id)).filter((g) => g.id !== demoteGoalId);
      if (others.length) return res.status(409).json(conflictPayload(others));
    }
    if (demoteGoalId) await prisma.goal.updateMany({ where: { id: demoteGoalId, userId: user.id, kind: "date" }, data: { priority: "secondary" } });
    const goal = await prisma.goal.update({ where: { id }, data: { ...input, status: "active", completedAt: null } });
    const { created, removed, plan } = await replanFromToday(user.id, today);
    res.json({ goal, created, removed, warnings: plan.warnings });
  } catch (e) {
    const msg = validation(e);
    if (!msg) throw e;
    res.status(400).json({ error: msg });
  }
}));

// Fjern et mål. Målet beholdes som «avlyst» (kan angres senere); fullførte økter røres ikke.
goalsRouter.delete("/:id", ah(async (req, res) => {
  const user = await currentUser(req);
  const id = Number(req.params.id);
  const target = await prisma.goal.findFirst({ where: { id, userId: user.id } });
  if (!target) return res.status(404).json({ error: "Ikke funnet" });
  if (target.kind === "default") return res.status(400).json({ error: "Det stående målet kan ikke fjernes." });
  await prisma.goal.update({ where: { id }, data: { status: "cancelled" } });
  const { created, removed, plan } = await replanFromToday(user.id);
  res.json({ ok: true, created, removed, warnings: plan.warnings });
}));
