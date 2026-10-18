-- AlterTable
ALTER TABLE "TvboxConfig" ADD COLUMN     "autoPublish" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoPublishLimit" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "autoPublishStats" JSONB;

