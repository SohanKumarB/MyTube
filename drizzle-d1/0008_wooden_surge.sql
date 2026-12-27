CREATE TABLE `video_transcript_segments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`transcriptId` integer NOT NULL,
	`videoId` integer NOT NULL,
	`cueIndex` integer NOT NULL,
	`startMs` integer NOT NULL,
	`endMs` integer NOT NULL,
	`text` text NOT NULL,
	FOREIGN KEY (`transcriptId`) REFERENCES `video_transcripts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transcript_segments_transcript_cue_idx` ON `video_transcript_segments` (`transcriptId`,`cueIndex`);--> statement-breakpoint
CREATE INDEX `transcript_segments_video_start_idx` ON `video_transcript_segments` (`videoId`,`startMs`);--> statement-breakpoint
CREATE TABLE `video_transcripts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`videoId` integer NOT NULL,
	`sourceType` text NOT NULL,
	`language` text DEFAULT 'en' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`hasTimestamps` integer DEFAULT false NOT NULL,
	`cueCount` integer DEFAULT 0 NOT NULL,
	`wordCount` integer DEFAULT 0 NOT NULL,
	`contentHash` text NOT NULL,
	`fullText` text NOT NULL,
	`vttText` text,
	`allowExternalAi` integer DEFAULT false NOT NULL,
	`externalAiConsentAt` integer,
	`externalAiConsentPurpose` text,
	`externalAiDisclosureVersion` text,
	`createdByUserId` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_transcripts_videoId_unique` ON `video_transcripts` (`videoId`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_transcripts_video_id_idx` ON `video_transcripts` (`videoId`);