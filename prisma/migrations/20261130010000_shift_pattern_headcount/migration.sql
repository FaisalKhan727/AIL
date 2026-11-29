-- DropIndex
DROP INDEX "Shift_companyId_startAt_idx";

-- DropIndex
DROP INDEX "Shift_guardId_startAt_idx";

-- AlterTable
ALTER TABLE "ShiftTemplate" ADD COLUMN     "headcount" INTEGER NOT NULL DEFAULT 1;

