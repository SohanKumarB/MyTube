CREATE TABLE `moderation_audit_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`reportId` integer,
	`reportPublicId` text NOT NULL,
	`videoId` integer,
	`actorUserId` integer,
	`action` text NOT NULL,
	`fromStatus` text,
	`toStatus` text NOT NULL,
	`note` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`reportId`) REFERENCES `video_reports`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_report_created_idx` ON `moderation_audit_logs` (`reportId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_actor_created_idx` ON `moderation_audit_logs` (`actorUserId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `video_reports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`publicId` text NOT NULL,
	`videoId` integer,
	`videoPublicId` text NOT NULL,
	`videoTitleSnapshot` text NOT NULL,
	`videoOwnerUserId` integer,
	`reporterUserId` integer,
	`category` text NOT NULL,
	`description` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`assignedModeratorId` integer,
	`reviewedByUserId` integer,
	`resolutionNote` text,
	`reviewedAt` integer,
	`resolvedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`videoOwnerUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reporterUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`assignedModeratorId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reviewedByUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_reports_public_id_idx` ON `video_reports` (`publicId`);--> statement-breakpoint
CREATE INDEX `video_reports_status_created_idx` ON `video_reports` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `video_reports_video_created_idx` ON `video_reports` (`videoId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `video_reports_reporter_created_idx` ON `video_reports` (`reporterUserId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `video_reports_assignee_status_idx` ON `video_reports` (`assignedModeratorId`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_reports_active_user_video_idx` ON `video_reports` (`videoId`,`reporterUserId`) WHERE "video_reports"."videoId" IS NOT NULL AND "video_reports"."reporterUserId" IS NOT NULL AND "video_reports"."status" IN ('pending', 'reviewing');