CREATE TABLE `video_ai_artifacts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`publicId` text NOT NULL,
	`videoId` integer NOT NULL,
	`transcriptId` integer NOT NULL,
	`artifactType` text NOT NULL,
	`transcriptVersion` integer NOT NULL,
	`transcriptContentHash` text NOT NULL,
	`status` text NOT NULL,
	`provider` text,
	`model` text,
	`payloadJson` text NOT NULL,
	`generatedByUserId` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transcriptId`) REFERENCES `video_transcripts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`generatedByUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_artifacts_publicId_unique` ON `video_ai_artifacts` (`publicId`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_artifacts_public_id_idx` ON `video_ai_artifacts` (`publicId`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_artifacts_video_type_idx` ON `video_ai_artifacts` (`videoId`,`artifactType`);--> statement-breakpoint
CREATE INDEX `video_ai_artifacts_transcript_idx` ON `video_ai_artifacts` (`transcriptId`);--> statement-breakpoint
CREATE TABLE `video_ai_jobs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`publicId` text NOT NULL,
	`videoId` integer NOT NULL,
	`transcriptId` integer NOT NULL,
	`requestedByUserId` integer,
	`artifactType` text NOT NULL,
	`transcriptVersion` integer NOT NULL,
	`transcriptContentHash` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`provider` text,
	`model` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`errorCode` text,
	`errorMessage` text,
	`leaseOwner` text,
	`lockedAt` integer,
	`startedAt` integer,
	`completedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transcriptId`) REFERENCES `video_transcripts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requestedByUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_jobs_publicId_unique` ON `video_ai_jobs` (`publicId`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_jobs_public_id_idx` ON `video_ai_jobs` (`publicId`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_ai_jobs_active_video_type_idx` ON `video_ai_jobs` (`videoId`,`artifactType`) WHERE "video_ai_jobs"."status" IN ('queued', 'processing');--> statement-breakpoint
CREATE INDEX `video_ai_jobs_status_created_idx` ON `video_ai_jobs` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `video_ai_jobs_video_created_idx` ON `video_ai_jobs` (`videoId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `video_ai_jobs_requester_created_idx` ON `video_ai_jobs` (`requestedByUserId`,`createdAt`);--> statement-breakpoint
CREATE VIRTUAL TABLE `video_transcript_fts` USING fts5(
	`videoId` UNINDEXED,
	`fullText`,
	tokenize = 'unicode61 remove_diacritics 2'
);--> statement-breakpoint
INSERT INTO `video_transcript_fts` (`videoId`, `fullText`)
SELECT `videoId`, `fullText` FROM `video_transcripts`;