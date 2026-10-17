-- CreateEnum
CREATE TYPE "CloudScope" AS ENUM ('GLOBAL', 'PRIVATE');

-- CreateEnum
CREATE TYPE "CloudAuthStatus" AS ENUM ('WAITING', 'SCANNED', 'CONFIRMING', 'SUCCESS', 'EXPIRED', 'CANCELLED', 'FAILED', 'UNSUPPORTED');

-- CreateEnum
CREATE TYPE "EntitlementStatus" AS ENUM ('VERIFIED', 'UNVERIFIED', 'UNSUPPORTED');

-- AlterTable
ALTER TABLE "MediaSource" ADD COLUMN     "credentialExpiresAt" TIMESTAMP(3),
ADD COLUMN     "credentialVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "priority" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "providerAccountId" TEXT,
ADD COLUMN     "scope" "CloudScope" NOT NULL DEFAULT 'GLOBAL',
ADD COLUMN     "sharedPlayback" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "MediaFile" ADD COLUMN     "resolutionHeight" INTEGER;

-- AlterTable
ALTER TABLE "PlaybackSession" ADD COLUMN     "previousSessionId" TEXT;

-- CreateTable
CREATE TABLE "CloudAuthSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "scope" "CloudScope" NOT NULL,
    "provider" TEXT NOT NULL,
    "status" "CloudAuthStatus" NOT NULL DEFAULT 'WAITING',
    "providerState" TEXT,
    "displayName" TEXT,
    "error" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "scannedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "sourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloudAuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CloudSyncRoot" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "remoteFolderId" TEXT NOT NULL,
    "folderName" TEXT NOT NULL,
    "folderPath" TEXT NOT NULL,
    "recursive" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "excludes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloudSyncRoot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CloudEntitlement" (
    "sourceId" TEXT NOT NULL,
    "status" "EntitlementStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "tier" TEXT,
    "expiresAt" TIMESTAMP(3),
    "capacityBytes" BIGINT,
    "usedBytes" BIGINT,
    "maxResolution" TEXT,
    "message" TEXT,
    "checkedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CloudEntitlement_pkey" PRIMARY KEY ("sourceId")
);

-- CreateTable
CREATE TABLE "PlaybackSourcePreference" (
    "userId" TEXT NOT NULL,
    "titleId" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlaybackSourcePreference_pkey" PRIMARY KEY ("userId","titleId")
);

-- CreateIndex
CREATE INDEX "CloudAuthSession_userId_createdAt_idx" ON "CloudAuthSession"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CloudSyncRoot_sourceId_remoteFolderId_key" ON "CloudSyncRoot"("sourceId", "remoteFolderId");

-- CreateIndex
CREATE INDEX "MediaSource_scope_ownerUserId_idx" ON "MediaSource"("scope", "ownerUserId");

-- CreateIndex
CREATE INDEX "PlaybackSession_sourceId_status_idx" ON "PlaybackSession"("sourceId", "status");

-- AddForeignKey
ALTER TABLE "MediaSource" ADD CONSTRAINT "MediaSource_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloudAuthSession" ADD CONSTRAINT "CloudAuthSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloudAuthSession" ADD CONSTRAINT "CloudAuthSession_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "MediaSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloudSyncRoot" ADD CONSTRAINT "CloudSyncRoot_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "MediaSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CloudEntitlement" ADD CONSTRAINT "CloudEntitlement_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "MediaSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSourcePreference" ADD CONSTRAINT "PlaybackSourcePreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaybackSourcePreference" ADD CONSTRAINT "PlaybackSourcePreference_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "MediaSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A PRIVATE source always has an owner; a GLOBAL source never does.
ALTER TABLE "MediaSource" ADD CONSTRAINT "MediaSource_scope_owner_check"
  CHECK (("scope" = 'GLOBAL' AND "ownerUserId" IS NULL) OR ("scope" = 'PRIVATE' AND "ownerUserId" IS NOT NULL));
