CREATE TABLE `media_uploads` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`storageKey` text NOT NULL,
	`userId` integer NOT NULL,
	`kind` text NOT NULL,
	`bucket` text NOT NULL,
	`mimeType` text NOT NULL,
	`fileSizeBytes` integer NOT NULL,
	`claimedAt` integer,
	`claimedByEntity` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_uploads_storageKey_unique` ON `media_uploads` (`storageKey`);--> statement-breakpoint
CREATE INDEX `media_uploads_user_idx` ON `media_uploads` (`userId`);--> statement-breakpoint
CREATE INDEX `media_uploads_claimed_idx` ON `media_uploads` (`claimedAt`,`createdAt`);