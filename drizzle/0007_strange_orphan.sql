PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_moderation_audit_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`targetType` text DEFAULT 'report' NOT NULL,
	`reportId` integer,
	`reportPublicId` text,
	`videoId` integer,
	`videoPublicId` text,
	`actorUserId` integer,
	`action` text NOT NULL,
	`fromStatus` text,
	`toStatus` text,
	`note` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`reportId`) REFERENCES `video_reports`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`videoId`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_moderation_audit_logs`("id", "targetType", "reportId", "reportPublicId", "videoId", "videoPublicId", "actorUserId", "action", "fromStatus", "toStatus", "note", "createdAt") SELECT "id", 'report', "reportId", "reportPublicId", "videoId", (SELECT vr."videoPublicId" FROM `video_reports` vr WHERE vr.`id` = `moderation_audit_logs`.`reportId`), "actorUserId", "action", "fromStatus", "toStatus", "note", "createdAt" FROM `moderation_audit_logs`;--> statement-breakpoint
DROP TABLE `moderation_audit_logs`;--> statement-breakpoint
ALTER TABLE `__new_moderation_audit_logs` RENAME TO `moderation_audit_logs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_report_created_idx` ON `moderation_audit_logs` (`reportId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_actor_created_idx` ON `moderation_audit_logs` (`actorUserId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_video_created_idx` ON `moderation_audit_logs` (`videoId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_video_public_idx` ON `moderation_audit_logs` (`videoPublicId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `moderation_audit_logs_created_idx` ON `moderation_audit_logs` (`createdAt`);