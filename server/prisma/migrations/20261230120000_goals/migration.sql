-- v2: mål (Goal) og planmotor-felter.
-- Skrevet for hånd som en REN TILLEGGSMIGRERING: bare CREATE TABLE og
-- ALTER TABLE … ADD COLUMN. Ingen tabeller bygges om, ingen rader flyttes
-- eller slettes. Selve dataflyttingen (gammelt løpsmål → Goal, stående mål
-- per bruker) gjøres idempotent av serveren ved oppstart (services/goals.ts).

-- CreateTable
CREATE TABLE "Goal" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "date" DATETIME,
    "distanceKm" REAL,
    "targetTimeSec" INTEGER,
    "runsPerWeek" INTEGER,
    "endDate" DATETIME,
    "priority" TEXT NOT NULL DEFAULT 'main',
    "status" TEXT NOT NULL DEFAULT 'active',
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Goal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Goal_userId_idx" ON "Goal"("userId");

-- AlterTable
ALTER TABLE "User" ADD COLUMN "planEpoch" DATETIME;
ALTER TABLE "User" ADD COLUMN "goalsMigratedAt" DATETIME;

-- AlterTable
ALTER TABLE "PlannedSession" ADD COLUMN "goalId" INTEGER REFERENCES "Goal" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PlannedSession" ADD COLUMN "origin" TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE "PlannedSession" ADD COLUMN "lightWeek" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PlannedSession" ADD COLUMN "expectedLoad" REAL;
ALTER TABLE "PlannedSession" ADD COLUMN "limitNote" TEXT;

-- CreateIndex
CREATE INDEX "PlannedSession_goalId_idx" ON "PlannedSession"("goalId");
