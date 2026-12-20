CREATE TABLE `tool_decisions` (
	`execution_id` text NOT NULL,
	`request_id` text NOT NULL,
	`generation` text NOT NULL,
	`command_id` text NOT NULL,
	`revision` integer NOT NULL,
	`decision` text NOT NULL,
	`reason_code` text NOT NULL,
	`tool_name` text NOT NULL,
	`arguments_hash` text NOT NULL,
	`argument_summary` text NOT NULL,
	`approval_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`execution_id`, `request_id`),
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "tool_decision_value" CHECK("tool_decisions"."decision" in ('allow','deny','pending_approval')),
	CONSTRAINT "tool_decision_revision" CHECK("tool_decisions"."revision" > 0),
	CONSTRAINT "tool_decision_summary" CHECK(length("tool_decisions"."argument_summary") between 1 and 1024)
) STRICT;
--> statement-breakpoint
CREATE INDEX `tool_decisions_approval` ON `tool_decisions` (`approval_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_audit_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`role` text NOT NULL,
	`operation` text NOT NULL,
	`object_type` text NOT NULL,
	`object_id` text NOT NULL,
	`outcome` text NOT NULL,
	`reason_code` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "audit_role" CHECK("__new_audit_entries"."role" in ('Admin','Builder','Member','Approver','System'))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_audit_entries`("id", "actor_id", "role", "operation", "object_type", "object_id", "outcome", "reason_code", "created_at") SELECT "id", "actor_id", "role", "operation", "object_type", "object_id", "outcome", "reason_code", "created_at" FROM `audit_entries`;--> statement-breakpoint
DROP TABLE `audit_entries`;--> statement-breakpoint
ALTER TABLE `__new_audit_entries` RENAME TO `audit_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `audit_recent` ON `audit_entries` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `audit_operation` ON `audit_entries` (`operation`,`created_at`);