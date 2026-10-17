-- TMDB / metadata provider links, field-level overrides, media match review,
-- resumable sync jobs and playback sessions. Additive only: no column or table
-- is dropped and existing rows keep their values.

-- AlterEnum
ALTER TYPE "SourceStatus" ADD VALUE 'AUTHORIZATION_REQUIRED';

-- CreateEnum
CREATE TYPE "RightsStatus" AS ENUM ('UNSPECIFIED', 'CLEARED', 'RESTRICTED');

-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('UNMATCHED', 'AUTO_MATCHED', 'NEEDS_REVIEW', 'CONFIRMED', 'IGNORED');

-- CreateEnum
CREATE TYPE "PlaybackStatus" AS ENUM ('ACTIVE', 'FAILED', 'REVOKED');

-- AlterTable
ALTER TABLE "Episode" ADD COLUMN     "airDate" TIMESTAMP(3),
ADD COLUMN     "metadataOverrides" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "stillUrl" TEXT,
ADD COLUMN     "tmdbId" INTEGER;

-- AlterTable
ALTER TABLE "MediaFile" ADD COLUMN     "folderId" TEXT,
ADD COLUMN     "matchCandidates" JSONB,
ADD COLUMN     "matchScore" DOUBLE PRECISION,
ADD COLUMN     "matchStatus" "MatchStatus" NOT NULL DEFAULT 'UNMATCHED',
ADD COLUMN     "modifiedAt" TIMESTAMP(3),
ADD COLUMN     "probe" JSONB,
ADD COLUMN     "probedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MediaSource" ADD COLUMN     "syncIntervalMin" INTEGER;

-- AlterTable
ALTER TABLE "Season" ADD COLUMN     "airDate" TIMESTAMP(3),
ADD COLUMN     "metadataOverrides" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "posterUrl" TEXT,
ADD COLUMN     "tmdbId" INTEGER;

-- AlterTable
ALTER TABLE "SyncJob" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "cursor" TEXT,
ADD COLUMN     "heartbeatAt" TIMESTAMP(3),
ADD COLUMN     "log" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "scanStartedAt" TIMESTAMP(3),
ADD COLUMN     "trigger" TEXT NOT NULL DEFAULT 'manual';

-- AlterTable
ALTER TABLE "Title" ADD COLUMN     "cast" JSONB,
ADD COLUMN     "externalIds" JSONB,
ADD COLUMN     "metadataLanguage" TEXT,
ADD COLUMN     "metadataOverrides" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "metadataProvider" TEXT,
ADD COLUMN     "metadataSnapshot" JSONB,
ADD COLUMN     "metadataSyncError" TEXT,
ADD COLUMN     "metadataSyncedAt" TIMESTAMP(3),
ADD COLUMN     "rightsExpiresAt" TIMESTAMP(3),
ADD COLUMN     "rightsStatus" "RightsStatus" NOT NULL DEFAULT 'UNSPECIFIED',
ADD COLUMN     "tmdbId" INTEGER,
ADD COLUMN     "voteCount" INTEGER;

-- CreateTable
CREATE TABLE "MetadataSyncJob" (
    "id" TEXT NOT NULL,
    "status" "SyncStatus" NOT NULL DEFAULT 'QUEUED',
    "provider" TEXT NOT NULL,
    "titleIds" TEXT[],
    "total" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "errors" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "triggeredById" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MetadataSyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlaybackSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "titleId" TEXT NOT NULL,
    "episodeId" TEXT,
    "mediaFileId" TEXT,
    "sourceId" TEXT,
    "status" "PlaybackStatus" NOT NULL DEFAULT 'ACTIVE',
    "errorCode" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaybackSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MetadataSyncJob_createdAt_idx" ON "MetadataSyncJob"("createdAt");

-- CreateIndex
CREATE INDEX "PlaybackSession_userId_createdAt_idx" ON "PlaybackSession"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PlaybackSession_createdAt_idx" ON "PlaybackSession"("createdAt");

-- CreateIndex
CREATE INDEX "MediaFile_matchStatus_idx" ON "MediaFile"("matchStatus");

-- CreateIndex
CREATE UNIQUE INDEX "Title_type_tmdbId_key" ON "Title"("type", "tmdbId");

-- CreateIndex
CREATE UNIQUE INDEX "Title_metadataProvider_metadataRef_key" ON "Title"("metadataProvider", "metadataRef");

-- AddForeignKey
ALTER TABLE "MetadataSyncJob" ADD CONSTRAINT "MetadataSyncJob_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSession" ADD CONSTRAINT "PlaybackSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSession" ADD CONSTRAINT "PlaybackSession_titleId_fkey" FOREIGN KEY ("titleId") REFERENCES "Title"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSession" ADD CONSTRAINT "PlaybackSession_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSession" ADD CONSTRAINT "PlaybackSession_mediaFileId_fkey" FOREIGN KEY ("mediaFileId") REFERENCES "MediaFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSession" ADD CONSTRAINT "PlaybackSession_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "MediaSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: files already mapped by an administrator or the previous
-- auto-matcher count as confirmed; everything else stays UNMATCHED.
UPDATE "MediaFile" SET "matchStatus" = 'CONFIRMED' WHERE "titleId" IS NOT NULL;
