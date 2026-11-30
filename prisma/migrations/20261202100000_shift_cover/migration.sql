ALTER TABLE "Shift" ADD COLUMN "coverRequestedAt" TIMESTAMP(3);
ALTER TABLE "Shift" ADD COLUMN "coverReason" TEXT;
ALTER TABLE "Shift" ADD COLUMN "replacedGuardId" TEXT;
CREATE INDEX "Shift_companyId_coverRequestedAt_idx" ON "Shift"("companyId", "coverRequestedAt");
