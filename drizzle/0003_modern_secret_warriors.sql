CREATE INDEX `comments_parent_idx` ON `comments` (`parentId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `subscriptions_channel_idx` ON `subscriptions` (`channelUserId`,`createdAt`);