-- CreateTable
CREATE TABLE "Budget" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "scopeId" TEXT,
    "period" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "hours" DECIMAL(65,30),
    "labourCost" DECIMAL(65,30),
    "revenue" DECIMAL(65,30),
    "marginPct" DECIMAL(65,30),
    "notes" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Budget_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Budget_companyId_period_periodStart_idx" ON "Budget"("companyId", "period", "periodStart");

-- CreateIndex
CREATE UNIQUE INDEX "Budget_companyId_scope_scopeId_period_periodStart_key" ON "Budget"("companyId", "scope", "scopeId", "period", "periodStart");

