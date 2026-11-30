-- AlterTable
ALTER TABLE "Shift" ADD COLUMN     "clockInDistanceM" INTEGER,
ADD COLUMN     "clockInMethod" TEXT,
ADD COLUMN     "clockOutDistanceM" INTEGER,
ADD COLUMN     "clockOutMethod" TEXT,
ADD COLUMN     "offSite" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recordedOffline" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "geofenceM" INTEGER NOT NULL DEFAULT 200,
ADD COLUMN     "kioskToken" TEXT,
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "qrSecret" TEXT;

-- CreateTable
CREATE TABLE "ShiftBreak" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3),
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftBreak_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdjustmentRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "proposedStart" TIMESTAMP(3),
    "proposedEnd" TIMESTAMP(3),
    "proposedBreakMins" INTEGER,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdjustmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceAlert" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sentTo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttendanceAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayRuleSet" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "rules" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "source" TEXT,
    "notes" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),

    CONSTRAINT "PayRuleSet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShiftBreak_shiftId_idx" ON "ShiftBreak"("shiftId");

-- CreateIndex
CREATE INDEX "AdjustmentRequest_companyId_status_idx" ON "AdjustmentRequest"("companyId", "status");

-- CreateIndex
CREATE INDEX "AdjustmentRequest_guardId_idx" ON "AdjustmentRequest"("guardId");

-- CreateIndex
CREATE INDEX "AttendanceAlert_companyId_createdAt_idx" ON "AttendanceAlert"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceAlert_shiftId_kind_key" ON "AttendanceAlert"("shiftId", "kind");

-- CreateIndex
CREATE INDEX "PayRuleSet_companyId_effectiveFrom_idx" ON "PayRuleSet"("companyId", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "Site_kioskToken_key" ON "Site"("kioskToken");

-- AddForeignKey
ALTER TABLE "ShiftBreak" ADD CONSTRAINT "ShiftBreak_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdjustmentRequest" ADD CONSTRAINT "AdjustmentRequest_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE;

