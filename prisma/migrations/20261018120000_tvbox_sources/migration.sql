-- CreateEnum
CREATE TYPE "TvboxScope" AS ENUM ('GLOBAL', 'PRIVATE');

-- CreateTable
CREATE TABLE "TvboxConfig" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "TvboxScope" NOT NULL DEFAULT 'GLOBAL',
    "ownerId" TEXT,
    "sourceUrl" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "currentVersion" INTEGER NOT NULL DEFAULT 0,
    "spider" TEXT,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "refreshIntervalMin" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TvboxConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxConfigVersion" (
    "id" TEXT NOT NULL,
    "configId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "raw" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "siteCount" INTEGER NOT NULL DEFAULT 0,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TvboxConfigVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxSite" (
    "id" TEXT NOT NULL,
    "configId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" INTEGER NOT NULL,
    "api" TEXT NOT NULL,
    "ext" TEXT NOT NULL DEFAULT '',
    "jar" TEXT NOT NULL DEFAULT '',
    "logo" TEXT NOT NULL DEFAULT '',
    "searchable" BOOLEAN NOT NULL DEFAULT true,
    "quickSearch" BOOLEAN NOT NULL DEFAULT true,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "raw" JSONB NOT NULL DEFAULT '{}',
    "support" TEXT NOT NULL DEFAULT 'supported',
    "lastLatencyMs" INTEGER,
    "lastCheckedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "mediaSourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TvboxSite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxHealthLog" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "check" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TvboxHealthLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxResource" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "vodId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" TEXT,
    "pic" TEXT,
    "remarks" TEXT,
    "typeName" TEXT,
    "titleId" TEXT,
    "matchStatus" "MatchStatus" NOT NULL DEFAULT 'UNMATCHED',
    "offline" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TvboxResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxLine" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TvboxLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TvboxEpisode" (
    "id" TEXT NOT NULL,
    "lineId" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "playId" TEXT NOT NULL,
    "episodeId" TEXT,
    "mediaFileId" TEXT,

    CONSTRAINT "TvboxEpisode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TvboxConfig_scope_ownerId_idx" ON "TvboxConfig"("scope", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "TvboxConfigVersion_configId_version_key" ON "TvboxConfigVersion"("configId", "version");

-- CreateIndex
CREATE INDEX "TvboxSite_enabled_idx" ON "TvboxSite"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "TvboxSite_configId_key_key" ON "TvboxSite"("configId", "key");

-- CreateIndex
CREATE INDEX "TvboxHealthLog_siteId_createdAt_idx" ON "TvboxHealthLog"("siteId", "createdAt");

-- CreateIndex
CREATE INDEX "TvboxResource_titleId_idx" ON "TvboxResource"("titleId");

-- CreateIndex
CREATE UNIQUE INDEX "TvboxResource_siteId_vodId_key" ON "TvboxResource"("siteId", "vodId");

-- CreateIndex
CREATE UNIQUE INDEX "TvboxLine_resourceId_position_key" ON "TvboxLine"("resourceId", "position");

-- CreateIndex
CREATE INDEX "TvboxEpisode_episodeId_idx" ON "TvboxEpisode"("episodeId");

-- CreateIndex
CREATE UNIQUE INDEX "TvboxEpisode_lineId_index_key" ON "TvboxEpisode"("lineId", "index");

-- AddForeignKey
ALTER TABLE "TvboxConfig" ADD CONSTRAINT "TvboxConfig_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxConfigVersion" ADD CONSTRAINT "TvboxConfigVersion_configId_fkey" FOREIGN KEY ("configId") REFERENCES "TvboxConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxSite" ADD CONSTRAINT "TvboxSite_configId_fkey" FOREIGN KEY ("configId") REFERENCES "TvboxConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxSite" ADD CONSTRAINT "TvboxSite_mediaSourceId_fkey" FOREIGN KEY ("mediaSourceId") REFERENCES "MediaSource"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxHealthLog" ADD CONSTRAINT "TvboxHealthLog_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "TvboxSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxResource" ADD CONSTRAINT "TvboxResource_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "TvboxSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxResource" ADD CONSTRAINT "TvboxResource_titleId_fkey" FOREIGN KEY ("titleId") REFERENCES "Title"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxLine" ADD CONSTRAINT "TvboxLine_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "TvboxResource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxEpisode" ADD CONSTRAINT "TvboxEpisode_lineId_fkey" FOREIGN KEY ("lineId") REFERENCES "TvboxLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TvboxEpisode" ADD CONSTRAINT "TvboxEpisode_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

