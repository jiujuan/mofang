PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`command_id` text NOT NULL,
	`generation` text NOT NULL,
	`request_id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`tool_name` text NOT NULL,
	`risk_level` text NOT NULL,
	`status` text DEFAULT 'Pending' NOT NULL,
	`arguments_hash` text NOT NULL,
	`argument_summary` text NOT NULL,
	`requester_id` text NOT NULL,
	`requested_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_at` integer,
	`decided_by` text,
	`decision_reason` text,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requester_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "approval_revision" CHECK("approvals"."revision" > 0),
	CONSTRAINT "approval_risk" CHECK("approvals"."risk_level" in ('low','high')),
	CONSTRAINT "approval_status" CHECK("approvals"."status" in ('Pending','Approved','Rejected','Expired','Cancelled','Superseded','Invalidated')),
	CONSTRAINT "approval_window" CHECK("approvals"."expires_at" > "approvals"."requested_at"),
	CONSTRAINT "approval_summary" CHECK(length("approvals"."argument_summary") between 1 and 1024)
) STRICT;
--> statement-breakpoint
CREATE INDEX `approvals_pending` ON `approvals` (`status`,`expires_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `approvals_execution_id_request_id_unique` ON `approvals` (`execution_id`,`request_id`);--> statement-breakpoint
CREATE TABLE `approval_consumptions` (
	`id` text PRIMARY KEY NOT NULL,
	`approval_id` text NOT NULL,
	`approval_revision` integer NOT NULL,
	`consumed_at` integer NOT NULL,
	`outcome` text NOT NULL,
	FOREIGN KEY (`approval_id`) REFERENCES `approvals`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "consumption_revision" CHECK("approval_consumptions"."approval_revision" > 0),
	CONSTRAINT "consumption_outcome" CHECK("approval_consumptions"."outcome" in ('Claimed','Invalidated'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_consumptions_approval_id_unique` ON `approval_consumptions` (`approval_id`);--> statement-breakpoint
CREATE TABLE `audit_entries` (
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
	CONSTRAINT "audit_role" CHECK("audit_entries"."role" in ('Admin','Builder','Member','Approver'))
) STRICT;
--> statement-breakpoint
CREATE INDEX `audit_recent` ON `audit_entries` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `audit_operation` ON `audit_entries` (`operation`,`created_at`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
