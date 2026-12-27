CREATE TABLE `video_daily_metrics` (
	`videoId` integer NOT NULL,
	`dayKey` text NOT NULL,
	`viewsCount` integer DEFAULT 0 NOT NULL,
	`watchSeconds` integer DEFAULT 0 NOT NULL,
	`updatedAt` integer NOT NULL,
	PRIMARY KEY(`videoId`, `dayKey`),
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `video_daily_metrics_day_idx` ON `video_daily_metrics` (`dayKey`);--> statement-breakpoint
CREATE INDEX `video_likes_video_created_idx` ON `video_likes` (`videoId`,`createdAt`);