CREATE VIRTUAL TABLE `video_transcript_segment_fts` USING fts5(
	`videoId` UNINDEXED,
	`segmentId` UNINDEXED,
	`startMs` UNINDEXED,
	`text`,
	tokenize = 'unicode61 remove_diacritics 2'
);--> statement-breakpoint
INSERT INTO `video_transcript_segment_fts` (`videoId`, `segmentId`, `startMs`, `text`)
SELECT `videoId`, `id`, `startMs`, `text` FROM `video_transcript_segments`;
