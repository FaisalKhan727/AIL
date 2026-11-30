-- CreateTable
CREATE TABLE "EmployeeProfile" (
    "guardId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "positionTitle" TEXT,
    "awardClassification" TEXT,
    "standardHours" DECIMAL(65,30),
    "probationEndDate" TIMESTAMP(3),
    "reportingManagerId" TEXT,
    "workLocationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "dateOfBirth" TIMESTAMP(3),
    "address" TEXT,
    "personalEmail" TEXT,
    "paperwork" JSONB NOT NULL DEFAULT '{}',
    "rightToWork" TEXT,
    "visaType" TEXT,
    "visaExpiry" TIMESTAMP(3),
    "visaLastAlertDays" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeProfile_pkey" PRIMARY KEY ("guardId")
);

-- CreateTable
CREATE TABLE "EmergencyContact" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeDocument" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "lastAlertDays" INTEGER,
    "visibleToEmployee" BOOLEAN NOT NULL DEFAULT false,
    "requiresAcknowledgement" BOOLEAN NOT NULL DEFAULT false,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedName" TEXT,
    "uploadedBy" TEXT NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeDocumentFile" (
    "documentId" TEXT NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "EmployeeDocumentFile_pkey" PRIMARY KEY ("documentId")
);

-- CreateTable
CREATE TABLE "HrNote" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "level" TEXT,
    "date" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "documentId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HrNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HrChecklistItem" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "completedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HrChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeaveBalance" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "openingHours" DECIMAL(65,30) NOT NULL,
    "asAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaveBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EmployeeProfile_companyId_idx" ON "EmployeeProfile"("companyId");

-- CreateIndex
CREATE INDEX "EmployeeProfile_visaExpiry_idx" ON "EmployeeProfile"("visaExpiry");

-- CreateIndex
CREATE INDEX "EmergencyContact_guardId_idx" ON "EmergencyContact"("guardId");

-- CreateIndex
CREATE INDEX "EmergencyContact_companyId_idx" ON "EmergencyContact"("companyId");

-- CreateIndex
CREATE INDEX "EmployeeDocument_companyId_expiryDate_idx" ON "EmployeeDocument"("companyId", "expiryDate");

-- CreateIndex
CREATE INDEX "EmployeeDocument_guardId_idx" ON "EmployeeDocument"("guardId");

-- CreateIndex
CREATE INDEX "HrNote_guardId_date_idx" ON "HrNote"("guardId", "date");

-- CreateIndex
CREATE INDEX "HrNote_companyId_idx" ON "HrNote"("companyId");

-- CreateIndex
CREATE INDEX "HrChecklistItem_companyId_kind_completedAt_idx" ON "HrChecklistItem"("companyId", "kind", "completedAt");

-- CreateIndex
CREATE UNIQUE INDEX "HrChecklistItem_guardId_kind_key_key" ON "HrChecklistItem"("guardId", "kind", "key");

-- CreateIndex
CREATE INDEX "LeaveBalance_companyId_idx" ON "LeaveBalance"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "LeaveBalance_guardId_type_key" ON "LeaveBalance"("guardId", "type");

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmergencyContact" ADD CONSTRAINT "EmergencyContact_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeDocument" ADD CONSTRAINT "EmployeeDocument_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeDocumentFile" ADD CONSTRAINT "EmployeeDocumentFile_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "EmployeeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrNote" ADD CONSTRAINT "HrNote_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrNote" ADD CONSTRAINT "HrNote_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "EmployeeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HrChecklistItem" ADD CONSTRAINT "HrChecklistItem_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveBalance" ADD CONSTRAINT "LeaveBalance_guardId_fkey" FOREIGN KEY ("guardId") REFERENCES "Guard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data: each employee's single emergency contact (Guard.emergencyName /
-- emergencyPhone / emergencyRelation) becomes the first row of their list.
-- The legacy columns are left untouched, so nothing is lost. Mirrors
-- legacyEmergencyContact() in lib/hr.ts, which the app also applies on read
-- for any record written to the legacy columns later.
INSERT INTO "EmergencyContact" ("id", "companyId", "guardId", "name", "relationship", "phone", "position", "createdAt", "updatedAt")
SELECT
  'ecmig' || substr(md5(g."id"), 1, 20),
  g."companyId",
  g."id",
  COALESCE(NULLIF(btrim(g."emergencyName"), ''), 'Emergency contact'),
  NULLIF(btrim(g."emergencyRelation"), ''),
  COALESCE(btrim(g."emergencyPhone"), ''),
  0,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Guard" g
WHERE (NULLIF(btrim(g."emergencyName"), '') IS NOT NULL OR NULLIF(btrim(g."emergencyPhone"), '') IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM "EmergencyContact" e WHERE e."guardId" = g."id");
