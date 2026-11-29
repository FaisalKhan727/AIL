-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "dueDays" INTEGER NOT NULL DEFAULT 14,
ADD COLUMN     "libraryKey" TEXT,
ADD COLUMN     "libraryVersion" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Course_companyId_libraryKey_key" ON "Course"("companyId", "libraryKey");

