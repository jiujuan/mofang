CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`reviewer_id` text NOT NULL,
	`expected_revision` integer NOT NULL,
	`evidence_json` text NOT NULL,
	`conclusion` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "review_revision" CHECK("reviews"."expected_revision" > 0),
	CONSTRAINT "review_conclusion" CHECK("reviews"."conclusion" in ('unresolved','running','not_sent','stopped','timed_out','failed','normal')),
	CONSTRAINT "review_evidence" CHECK(json_valid("reviews"."evidence_json")),
	CONSTRAINT "review_reason" CHECK(length(trim("reviews"."reason")) between 1 and 1000)
) STRICT;
--> statement-breakpoint
CREATE INDEX `review_history` ON `reviews` (`execution_id`,`created_at`);