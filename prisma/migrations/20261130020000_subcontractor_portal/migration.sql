-- AlterTable
ALTER TABLE "Shift" ADD COLUMN     "subcontractorId" TEXT;

-- CreateTable
CREATE TABLE "SubcontractorUser" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "subcontractorId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "disabledAt" TIMESTAMP(3),
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubcontractorUser_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SubcontractorUser_email_key" ON "SubcontractorUser"("email");

-- CreateIndex
CREATE INDEX "SubcontractorUser_subcontractorId_idx" ON "SubcontractorUser"("subcontractorId");

-- CreateIndex
CREATE INDEX "SubcontractorUser_companyId_idx" ON "SubcontractorUser"("companyId");

-- CreateIndex
CREATE INDEX "Shift_subcontractorId_startAt_idx" ON "Shift"("subcontractorId", "startAt");

