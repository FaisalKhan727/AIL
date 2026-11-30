-- Phase 6 scale: background job queue, scheduled-task runs, and indexes for
-- large companies (live "on now" queries, timesheet queues, SMS log, incidents).

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "companyId" TEXT,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lastError" TEXT,
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CronRun" (
    "name" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "ms" INTEGER,
    "error" TEXT,
    "detail" JSONB,

    CONSTRAINT "CronRun_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE INDEX "Job_status_runAt_idx" ON "Job"("status", "runAt");

-- CreateIndex
CREATE INDEX "Job_companyId_createdAt_idx" ON "Job"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "Job_dedupeKey_status_idx" ON "Job"("dedupeKey", "status");

-- CreateIndex
CREATE INDEX "Incident_companyId_occurredAt_idx" ON "Incident"("companyId", "occurredAt");

-- CreateIndex
CREATE INDEX "Shift_companyId_endAt_idx" ON "Shift"("companyId", "endAt");

-- CreateIndex
CREATE INDEX "Shift_companyId_tsStatus_startAt_idx" ON "Shift"("companyId", "tsStatus", "startAt");

-- CreateIndex
CREATE INDEX "SmsLog_shiftId_idx" ON "SmsLog"("shiftId");

-- CreateIndex
CREATE INDEX "SmsLog_guardId_receivedAt_idx" ON "SmsLog"("guardId", "receivedAt");

