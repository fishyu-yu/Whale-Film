-- Private titles and source health. Additive only: new enum values / types,
-- nullable or defaulted columns, new indexes. Existing rows are unchanged.

-- AlterEnum
ALTER TYPE "PublishStatus" ADD VALUE 'PRIVATE';

-- CreateEnum
CREATE TYPE "SourceHealth" AS ENUM ('UNKNOWN', 'HEALTHY', 'DEGRADED', 'DOWN');

-- AlterTable
ALTER TABLE "Title" ADD COLUMN     "ownerRef" TEXT,
ADD COLUMN     "ownerUserId" TEXT;

-- AlterTable
ALTER TABLE "MediaSource" ADD COLUMN     "health" "SourceHealth" NOT NULL DEFAULT 'UNKNOWN',
ADD COLUMN     "healthCheckedAt" TIMESTAMP(3),
ADD COLUMN     "healthDetail" JSONB,
ADD COLUMN     "healthFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "healthMessage" TEXT;

-- CreateIndex
CREATE INDEX "Title_ownerUserId_idx" ON "Title"("ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Title_ownerUserId_ownerRef_key" ON "Title"("ownerUserId", "ownerRef");

-- AddForeignKey
ALTER TABLE "Title" ADD CONSTRAINT "Title_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A title is PRIVATE exactly when it has an owner, and a metadata reference
-- only makes sense for an owned title. Compared as text because a value added
-- by ALTER TYPE cannot be used in the transaction that adds it.
ALTER TABLE "Title" ADD CONSTRAINT "Title_private_owner_check"
  CHECK (("status"::text = 'PRIVATE') = ("ownerUserId" IS NOT NULL));
ALTER TABLE "Title" ADD CONSTRAINT "Title_owner_ref_check"
  CHECK ("ownerRef" IS NULL OR "ownerUserId" IS NOT NULL);
