PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`role` text NOT NULL,
	`kind` text DEFAULT 'answer' NOT NULL,
	`content` text NOT NULL,
	`sequence` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`turn_id`,`session_id`) REFERENCES `turns`(`id`,`session_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_role" CHECK("__new_messages"."role" in ('user','assistant')),
	CONSTRAINT "message_kind" CHECK("__new_messages"."kind" in ('answer','outcome_notice')),
	CONSTRAINT "message_sequence" CHECK("__new_messages"."sequence" > 0)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_messages`("id", "session_id", "turn_id", "role", "kind", "content", "sequence", "created_at") SELECT "id", "session_id", "turn_id", "role", 'answer', "content", "sequence", "created_at" FROM `messages`;--> statement-breakpoint
DROP TABLE `messages`;--> statement-breakpoint
ALTER TABLE `__new_messages` RENAME TO `messages`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `messages_by_session` ON `messages` (`session_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_turn_id_role_unique` ON `messages` (`turn_id`,`role`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_session_id_sequence_unique` ON `messages` (`session_id`,`sequence`);