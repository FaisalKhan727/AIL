-- CreateTable
CREATE TABLE "ClientShiftApproval" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvedAt" TIMESTAMP(3),
    "approvedByClientUserId" TEXT,
    "approvedByName" TEXT,
    "approvedStart" TIMESTAMP(3),
    "approvedEnd" TIMESTAMP(3),
    "approvedBreakMins" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientShiftApproval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientHoursQuery" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "proposedStart" TIMESTAMP(3),
    "proposedEnd" TIMESTAMP(3),
    "proposedBreakMins" INTEGER,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "billingOnly" BOOLEAN NOT NULL DEFAULT false,
    "createdByClientUserId" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,

    CONSTRAINT "ClientHoursQuery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientShiftApproval_shiftId_key" ON "ClientShiftApproval"("shiftId");

-- CreateIndex
CREATE INDEX "ClientShiftApproval_companyId_clientId_status_idx" ON "ClientShiftApproval"("companyId", "clientId", "status");

-- CreateIndex
CREATE INDEX "ClientHoursQuery_companyId_status_idx" ON "ClientHoursQuery"("companyId", "status");

-- CreateIndex
CREATE INDEX "ClientHoursQuery_clientId_createdAt_idx" ON "ClientHoursQuery"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientHoursQuery_shiftId_idx" ON "ClientHoursQuery"("shiftId");

-- AddForeignKey
ALTER TABLE "ClientShiftApproval" ADD CONSTRAINT "ClientShiftApproval_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientHoursQuery" ADD CONSTRAINT "ClientHoursQuery_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE;

