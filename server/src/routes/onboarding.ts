import { Router } from "express";
import { currentUser } from "../auth.js";
import { ah } from "../lib/http.js";
import { onboardUser, type OnboardingAnswers } from "../services/planner.js";

export const onboardingRouter = Router();

// Start en bruker: lagre svarene og lag planen med planmotoren.
// Løpsdato er valgfri – uten den trener brukeren mot det stående målet.
onboardingRouter.post("/generate", ah(async (req, res) => {
  const user = await currentUser(req);
  const answers = req.body?.answers as OnboardingAnswers;
  if (!answers?.daysPerWeek) {
    return res.status(400).json({ error: "Mangler antall økter per uke" });
  }

  try {
    res.json(await onboardUser(user, answers));
  } catch (e) {
    const isValidation = e instanceof Error && e.name === "ValidationError";
    if (!isValidation) console.error("Oppstart av plan feilet:", e);
    res
      .status(isValidation ? 400 : 500)
      .json({ error: isValidation ? (e as Error).message : "Kunne ikke lage plan. Prøv igjen." });
  }
}));
