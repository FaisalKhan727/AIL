-- Public holidays per state; locations carry their state.
DROP INDEX "PublicHoliday_companyId_date_key";
ALTER TABLE "PublicHoliday" ADD COLUMN "state" TEXT NOT NULL DEFAULT 'ALL';
ALTER TABLE "Site" ADD COLUMN "state" TEXT;
CREATE UNIQUE INDEX "PublicHoliday_companyId_date_state_key" ON "PublicHoliday"("companyId", "date", "state");
