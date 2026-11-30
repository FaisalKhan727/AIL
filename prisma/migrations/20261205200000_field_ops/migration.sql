-- CreateTable
CREATE TABLE "SiteFieldConfig" (
    "siteId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "welfareIntervalMins" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteFieldConfig_pkey" PRIMARY KEY ("siteId")
);

-- CreateTable
CREATE TABLE "WelfareCheck" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DUE',
    "checkedAt" TIMESTAMP(3),
    "remindedAt" TIMESTAMP(3),
    "escalatedAt" TIMESTAMP(3),
    "escalatedTo" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolvedNote" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "recordedOffline" BOOLEAN NOT NULL DEFAULT false,
    "clientOpId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WelfareCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PanicAlert" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "guardId" TEXT NOT NULL,
    "shiftId" TEXT,
    "siteId" TEXT,
    "incidentId" TEXT,
    "triggeredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "presses" INTEGER NOT NULL DEFAULT 1,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracyM" DOUBLE PRECISION,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolvedNote" TEXT,
    "notifiedTo" TEXT,
    "clientOpId" TEXT,

    CONSTRAINT "PanicAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OccurrenceEntry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "shiftId" TEXT,
    "guardId" TEXT,
    "adminUserId" TEXT,
    "authorName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "clientVisible" BOOLEAN NOT NULL DEFAULT true,
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" TEXT,
    "recordedOffline" BOOLEAN NOT NULL DEFAULT false,
    "clientOpId" TEXT,

    CONSTRAINT "OccurrenceEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OccurrencePhoto" (
    "entryId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "OccurrencePhoto_pkey" PRIMARY KEY ("entryId")
);

-- CreateTable
CREATE TABLE "VisitorLog" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT,
    "host" TEXT,
    "purpose" TEXT,
    "badgeNo" TEXT,
    "vehicleRego" TEXT,
    "phone" TEXT,
    "signedInAt" TIMESTAMP(3) NOT NULL,
    "signedInBy" TEXT NOT NULL,
    "signedInGuardId" TEXT,
    "signedOutAt" TIMESTAMP(3),
    "signedOutBy" TEXT,
    "clientOpId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitorLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitorPhoto" (
    "visitorId" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "VisitorPhoto_pkey" PRIMARY KEY ("visitorId")
);

-- CreateTable
CREATE TABLE "SiteAsset" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "identifier" TEXT,
    "notes" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "currentLoanId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SiteAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetLoan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "issuedTo" TEXT NOT NULL,
    "issuedToGuardId" TEXT,
    "issuedToCompany" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "issuedBy" TEXT NOT NULL,
    "dueBackAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "returnedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetLoan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostOrder" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "currentVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostOrderVersion" (
    "id" TEXT NOT NULL,
    "postOrderId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "changeNote" TEXT,
    "requireAck" BOOLEAN NOT NULL DEFAULT true,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedBy" TEXT NOT NULL,

    CONSTRAINT "PostOrderVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostOrderAck" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "postOrderId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "guardId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostOrderAck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormTemplate" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "siteIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "notifyOnSubmit" BOOLEAN NOT NULL DEFAULT false,
    "attachToReport" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormSubmission" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fields" JSONB NOT NULL DEFAULT '[]',
    "answers" JSONB NOT NULL DEFAULT '{}',
    "siteId" TEXT,
    "shiftId" TEXT,
    "guardId" TEXT,
    "adminUserId" TEXT,
    "submittedBy" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "recordedOffline" BOOLEAN NOT NULL DEFAULT false,
    "clientOpId" TEXT,
    "searchText" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "FormSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FormFile" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "FormFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SiteFieldConfig_companyId_idx" ON "SiteFieldConfig"("companyId");

-- CreateIndex
CREATE INDEX "WelfareCheck_companyId_status_dueAt_idx" ON "WelfareCheck"("companyId", "status", "dueAt");

-- CreateIndex
CREATE INDEX "WelfareCheck_guardId_dueAt_idx" ON "WelfareCheck"("guardId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "WelfareCheck_shiftId_dueAt_key" ON "WelfareCheck"("shiftId", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "WelfareCheck_companyId_clientOpId_key" ON "WelfareCheck"("companyId", "clientOpId");

-- CreateIndex
CREATE INDEX "PanicAlert_companyId_status_idx" ON "PanicAlert"("companyId", "status");

-- CreateIndex
CREATE INDEX "PanicAlert_guardId_triggeredAt_idx" ON "PanicAlert"("guardId", "triggeredAt");

-- CreateIndex
CREATE UNIQUE INDEX "PanicAlert_companyId_clientOpId_key" ON "PanicAlert"("companyId", "clientOpId");

-- CreateIndex
CREATE INDEX "OccurrenceEntry_companyId_occurredAt_idx" ON "OccurrenceEntry"("companyId", "occurredAt");

-- CreateIndex
CREATE INDEX "OccurrenceEntry_siteId_occurredAt_idx" ON "OccurrenceEntry"("siteId", "occurredAt");

-- CreateIndex
CREATE INDEX "OccurrenceEntry_siteId_category_occurredAt_idx" ON "OccurrenceEntry"("siteId", "category", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "OccurrenceEntry_companyId_clientOpId_key" ON "OccurrenceEntry"("companyId", "clientOpId");

-- CreateIndex
CREATE INDEX "VisitorLog_siteId_signedOutAt_idx" ON "VisitorLog"("siteId", "signedOutAt");

-- CreateIndex
CREATE INDEX "VisitorLog_companyId_signedInAt_idx" ON "VisitorLog"("companyId", "signedInAt");

-- CreateIndex
CREATE UNIQUE INDEX "VisitorLog_companyId_clientOpId_key" ON "VisitorLog"("companyId", "clientOpId");

-- CreateIndex
CREATE INDEX "SiteAsset_companyId_siteId_idx" ON "SiteAsset"("companyId", "siteId");

-- CreateIndex
CREATE INDEX "AssetLoan_companyId_returnedAt_idx" ON "AssetLoan"("companyId", "returnedAt");

-- CreateIndex
CREATE INDEX "AssetLoan_assetId_issuedAt_idx" ON "AssetLoan"("assetId", "issuedAt");

-- CreateIndex
CREATE INDEX "PostOrder_companyId_siteId_idx" ON "PostOrder"("companyId", "siteId");

-- CreateIndex
CREATE UNIQUE INDEX "PostOrderVersion_postOrderId_version_key" ON "PostOrderVersion"("postOrderId", "version");

-- CreateIndex
CREATE INDEX "PostOrderAck_companyId_guardId_idx" ON "PostOrderAck"("companyId", "guardId");

-- CreateIndex
CREATE UNIQUE INDEX "PostOrderAck_postOrderId_version_guardId_key" ON "PostOrderAck"("postOrderId", "version", "guardId");

-- CreateIndex
CREATE INDEX "FormTemplate_companyId_idx" ON "FormTemplate"("companyId");

-- CreateIndex
CREATE INDEX "FormSubmission_companyId_templateId_submittedAt_idx" ON "FormSubmission"("companyId", "templateId", "submittedAt");

-- CreateIndex
CREATE INDEX "FormSubmission_companyId_submittedAt_idx" ON "FormSubmission"("companyId", "submittedAt");

-- CreateIndex
CREATE INDEX "FormSubmission_siteId_submittedAt_idx" ON "FormSubmission"("siteId", "submittedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FormSubmission_companyId_clientOpId_key" ON "FormSubmission"("companyId", "clientOpId");

-- CreateIndex
CREATE INDEX "FormFile_submissionId_idx" ON "FormFile"("submissionId");

-- AddForeignKey
ALTER TABLE "OccurrencePhoto" ADD CONSTRAINT "OccurrencePhoto_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "OccurrenceEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitorPhoto" ADD CONSTRAINT "VisitorPhoto_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "VisitorLog"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLoan" ADD CONSTRAINT "AssetLoan_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "SiteAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostOrderVersion" ADD CONSTRAINT "PostOrderVersion_postOrderId_fkey" FOREIGN KEY ("postOrderId") REFERENCES "PostOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FormFile" ADD CONSTRAINT "FormFile_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "FormSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

