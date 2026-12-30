import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

/**
 * Datamappa (database + sesjoner). Standard er server/prisma/data; sett
 * TRENINGSAPP_DATA_DIR for å kjøre mot en KOPI – f.eks. når en migrering
 * eller ny planlogikk skal prøves uten å røre de ekte dataene.
 */
const DEFAULT_DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "prisma", "data");
export const DATA_DIR = process.env.TRENINGSAPP_DATA_DIR
  ? path.resolve(process.env.TRENINGSAPP_DATA_DIR)
  : DEFAULT_DATA_DIR;

export const prisma = new PrismaClient(
  process.env.TRENINGSAPP_DATA_DIR
    ? { datasourceUrl: `file:${path.join(DATA_DIR, "treningsapp.db").replace(/\\/g, "/")}` }
    : undefined
);

/**
 * SQLite-innstillinger for jevn drift: WAL lar lesing skje samtidig som en
 * Garmin-synk skriver (unngår «database is locked»), og busy_timeout gjør at
 * korte kollisjoner venter i stedet for å feile. WAL er en varig, fullt
 * reverserbar egenskap ved databasefilen – ingen data endres.
 */
export async function initDb(): Promise<void> {
  try {
    await prisma.$queryRawUnsafe("PRAGMA journal_mode=WAL;");
    await prisma.$queryRawUnsafe("PRAGMA busy_timeout=5000;");
  } catch (e) {
    console.warn("⚠️  Kunne ikke sette SQLite-pragmas (fortsetter):", e);
  }
}
