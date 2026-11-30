-- Patrols: sites, sub-sites (zones), checkpoints (NFC / QR / GPS / manual),
-- ordered routes, schedules, scan details, photos and alerts.

-- AlterTable
ALTER TABLE "PatrolJob" ADD COLUMN     "enforceOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "routeOrder" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "tour" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "windowEnd" TIMESTAMP(3),
ADD COLUMN     "windowStart" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PatrolRun" ADD COLUMN     "days" INTEGER[] DEFAULT ARRAY[0, 1, 2, 3, 4, 5, 6]::INTEGER[],
ADD COLUMN     "defaultGuardId" TEXT,
ADD COLUMN     "enforceOrder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "randomise" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "toursPerDay" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "windowEnd" TEXT,
ADD COLUMN     "windowStart" TEXT;

-- AlterTable
ALTER TABLE "PatrolScan" ADD COLUMN     "accuracyM" DOUBLE PRECISION,
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "flags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "guardId" TEXT,
ADD COLUMN     "method" TEXT,
ADD COLUMN     "opId" TEXT,
ADD COLUMN     "siteName" TEXT,
ADD COLUMN     "zoneName" TEXT;

-- CreateTable
CREATE TABLE "SiteZone" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "instructions" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "radiusM" INTEGER,
    "accessNotes" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Checkpoint" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT,
    "zoneId" TEXT,
    "name" TEXT NOT NULL,
    "instructions" TEXT,
    "address" TEXT,
    "method" TEXT NOT NULL DEFAULT 'QR',
    "nfcUid" TEXT,
    "qrCode" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "radiusM" INTEGER,
    "requirePhoto" BOOLEAN NOT NULL DEFAULT false,
    "requireNote" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Checkpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatrolRouteItem" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "checkpointId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "minDwellMins" INTEGER,

    CONSTRAINT "PatrolRouteItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatrolRunSite" (
    "runId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PatrolRunSite_pkey" PRIMARY KEY ("runId","siteId")
);

-- CreateTable
CREATE TABLE "PatrolScanPhoto" (
    "id" TEXT NOT NULL,
    "scanId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatrolScanPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PatrolAlert" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "sentTo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatrolAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SiteZone_companyId_idx" ON "SiteZone"("companyId");

-- CreateIndex
CREATE INDEX "SiteZone_siteId_idx" ON "SiteZone"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "Checkpoint_qrCode_key" ON "Checkpoint"("qrCode");

-- CreateIndex
CREATE INDEX "Checkpoint_companyId_idx" ON "Checkpoint"("companyId");

-- CreateIndex
CREATE INDEX "Checkpoint_siteId_idx" ON "Checkpoint"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "Checkpoint_companyId_nfcUid_key" ON "Checkpoint"("companyId", "nfcUid");

-- CreateIndex
CREATE INDEX "PatrolRouteItem_checkpointId_idx" ON "PatrolRouteItem"("checkpointId");

-- CreateIndex
CREATE UNIQUE INDEX "PatrolRouteItem_runId_checkpointId_key" ON "PatrolRouteItem"("runId", "checkpointId");

-- CreateIndex
CREATE INDEX "PatrolRunSite_siteId_idx" ON "PatrolRunSite"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "PatrolScanPhoto_scanId_key" ON "PatrolScanPhoto"("scanId");

-- CreateIndex
CREATE INDEX "PatrolAlert_companyId_createdAt_idx" ON "PatrolAlert"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PatrolAlert_jobId_key_key" ON "PatrolAlert"("jobId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "PatrolScan_jobId_opId_key" ON "PatrolScan"("jobId", "opId");

-- AddForeignKey
ALTER TABLE "SiteZone" ADD CONSTRAINT "SiteZone_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Checkpoint" ADD CONSTRAINT "Checkpoint_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Checkpoint" ADD CONSTRAINT "Checkpoint_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "SiteZone"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolRouteItem" ADD CONSTRAINT "PatrolRouteItem_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PatrolRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolRouteItem" ADD CONSTRAINT "PatrolRouteItem_checkpointId_fkey" FOREIGN KEY ("checkpointId") REFERENCES "Checkpoint"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolRunSite" ADD CONSTRAINT "PatrolRunSite_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PatrolRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolRunSite" ADD CONSTRAINT "PatrolRunSite_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolScanPhoto" ADD CONSTRAINT "PatrolScanPhoto_scanId_fkey" FOREIGN KEY ("scanId") REFERENCES "PatrolScan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatrolAlert" ADD CONSTRAINT "PatrolAlert_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "PatrolJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data: every legacy stop becomes a manual checkpoint with the SAME id (so
-- scans already recorded against it still line up) and a route item at the
-- same position. Jobs get their route order from the run's stops.
INSERT INTO "Checkpoint" ("id", "companyId", "siteId", "name", "instructions", "address", "method", "position", "active", "createdAt", "updatedAt")
SELECT s."id", r."companyId", NULL, s."name", s."instructions", s."address", 'MANUAL', s."position", true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "PatrolStop" s JOIN "PatrolRun" r ON r."id" = s."runId"
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "PatrolRouteItem" ("id", "runId", "checkpointId", "position")
SELECT 'pri' || md5(s."id"), s."runId", s."id", s."position"
FROM "PatrolStop" s
ON CONFLICT DO NOTHING;

UPDATE "PatrolJob" j
SET "routeOrder" = COALESCE((SELECT array_agg(s."id" ORDER BY s."position") FROM "PatrolStop" s WHERE s."runId" = j."runId"), ARRAY[]::TEXT[])
WHERE COALESCE(cardinality(j."routeOrder"), 0) = 0;
