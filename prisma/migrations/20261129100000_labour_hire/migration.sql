-- AlterTable
ALTER TABLE "Subcontractor" ADD COLUMN     "abnCheckedAt" TIMESTAMP(3),
ADD COLUMN     "abnEntityName" TEXT,
ADD COLUMN     "abnStatus" TEXT;

-- CreateTable
CREATE TABLE "LabourHireLicence" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "subcontractorId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "licenceNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'UNCHECKED',
    "registerStatus" TEXT,
    "holderName" TEXT,
    "expiresAt" TIMESTAMP(3),
    "conditions" TEXT,
    "source" TEXT,
    "evidence" TEXT,
    "checkedAt" TIMESTAMP(3),
    "checkedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LabourHireLicence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LabourHireLicence_companyId_idx" ON "LabourHireLicence"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "LabourHireLicence_subcontractorId_state_key" ON "LabourHireLicence"("subcontractorId", "state");

-- AddForeignKey
ALTER TABLE "LabourHireLicence" ADD CONSTRAINT "LabourHireLicence_subcontractorId_fkey" FOREIGN KEY ("subcontractorId") REFERENCES "Subcontractor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

