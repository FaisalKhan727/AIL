-- AlterTable
ALTER TABLE "Guard" ADD COLUMN     "allowances" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "PayRunLine" ADD COLUMN     "code" TEXT;

-- AlterTable
ALTER TABLE "Shift" ADD COLUMN     "allowanceClaims" JSONB,
ADD COLUMN     "shortBreakWaived" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "allowances" TEXT[] DEFAULT ARRAY[]::TEXT[];
