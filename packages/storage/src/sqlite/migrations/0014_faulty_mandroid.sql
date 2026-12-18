CREATE TABLE `task_workspaces` (
	`task_id` text PRIMARY KEY NOT NULL,
	`workspace_dir_id` text NOT NULL,
	`mode` text,
	`work_root` text,
	`base_ref` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`error_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`cleaned_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_dir_id`) REFERENCES `workspace_directories`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_workspace_mode" CHECK("task_workspaces"."mode" is null or "task_workspaces"."mode" in ('direct','worktree','staging')),
	CONSTRAINT "task_workspace_status" CHECK("task_workspaces"."status" in ('pending','provisioning','ready','failed','cleaned')),
	CONSTRAINT "task_workspace_times" CHECK("task_workspaces"."updated_at" >= "task_workspaces"."created_at"
    and ("task_workspaces"."cleaned_at" is null or "task_workspaces"."cleaned_at" >= "task_workspaces"."created_at"))
) STRICT;
--> statement-breakpoint
CREATE INDEX `task_workspaces_by_directory` ON `task_workspaces` (`workspace_dir_id`,`status`);--> statement-breakpoint
CREATE TABLE `workspace_changesets` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`task_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`status` text NOT NULL,
	`summary_json` text NOT NULL,
	`conflicts_json` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`applied_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`,`task_id`) REFERENCES `executions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`,`turn_id`) REFERENCES `executions`(`id`,`turn_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task_workspaces`(`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`turn_id`,`task_id`) REFERENCES `turns`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_changeset_status" CHECK("workspace_changesets"."status" in ('pending','conflicted','applying','recovery_required',
    'applied','discarded','superseded','expired','failed')),
	CONSTRAINT "workspace_changeset_content" CHECK("workspace_changesets"."revision" > 0 and json_valid("workspace_changesets"."summary_json")
    and ("workspace_changesets"."conflicts_json" is null or json_valid("workspace_changesets"."conflicts_json")))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_changesets_execution_id_unique` ON `workspace_changesets` (`execution_id`);--> statement-breakpoint
CREATE INDEX `workspace_changesets_by_task` ON `workspace_changesets` (`task_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `directory_grants` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`device_id` text NOT NULL,
	`canonical_path` text NOT NULL,
	`display_name` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "directory_grant_digest" CHECK(length("directory_grants"."token_hash") = 64 and lower("directory_grants"."token_hash") not glob '*[^0-9a-f]*'),
	CONSTRAINT "directory_grant_expiry" CHECK("directory_grants"."expires_at" > "directory_grants"."created_at"),
	CONSTRAINT "directory_grant_consumed" CHECK("directory_grants"."consumed_at" is null or "directory_grants"."consumed_at" >= "directory_grants"."created_at"),
	CONSTRAINT "directory_grant_fields" CHECK(length(trim("directory_grants"."device_id")) between 1 and 512
    and length(trim("directory_grants"."canonical_path")) between 1 and 4096
    and length(trim("directory_grants"."display_name")) between 1 and 255)
) STRICT;
--> statement-breakpoint
CREATE INDEX `directory_grants_by_owner` ON `directory_grants` (`owner_id`,`device_id`);--> statement-breakpoint
CREATE TABLE `workspace_directories` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`device_id` text NOT NULL,
	`kind` text NOT NULL,
	`canonical_path` text NOT NULL,
	`display_name` text NOT NULL,
	`fingerprint` text NOT NULL,
	`trust_state` text NOT NULL,
	`isolation_policy` text DEFAULT 'parallel' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`,`owner_id`) REFERENCES `workspaces`(`id`,`owner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_directory_kind" CHECK("workspace_directories"."kind" in ('default','selected')),
	CONSTRAINT "workspace_directory_trust" CHECK("workspace_directories"."trust_state" in ('trusted','untrusted','missing','unavailable')),
	CONSTRAINT "workspace_directory_policy" CHECK("workspace_directories"."isolation_policy" in ('parallel','serial','direct')),
	CONSTRAINT "workspace_directory_identity" CHECK(length(trim("workspace_directories"."device_id")) between 1 and 512
    and length(trim("workspace_directories"."canonical_path")) between 1 and 4096
    and length(trim("workspace_directories"."display_name")) between 1 and 255
    and length(trim("workspace_directories"."fingerprint")) between 1 and 1024),
	CONSTRAINT "workspace_directory_revision" CHECK("workspace_directories"."revision" > 0)
) STRICT;
--> statement-breakpoint
CREATE INDEX `workspace_directories_by_path` ON `workspace_directories` (`device_id`,`canonical_path`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_directories_workspace_id_device_id_unique` ON `workspace_directories` (`workspace_id`,`device_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_directories_id_workspace_id_owner_id_unique` ON `workspace_directories` (`id`,`workspace_id`,`owner_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`attempt_no` integer DEFAULT 1 NOT NULL,
	`state` text DEFAULT 'Queued' NOT NULL,
	`runtime_outcome` text,
	`failure_phase` text,
	`error_code` text,
	`stop_reason` text,
	`stop_requested_at` integer,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`deadline_at` integer,
	`started_at` integer,
	`runtime_ended_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`turn_id`,`session_id`,`task_id`) REFERENCES `turns`(`id`,`session_id`,`task_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "execution_attempt" CHECK("__new_executions"."attempt_no" >= 1 and "__new_executions"."revision" > 0),
	CONSTRAINT "execution_state" CHECK("__new_executions"."state" in ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing','Cancelled','Interrupted',
    'TimedOut','Failed','Succeeded')),
	CONSTRAINT "runtime_outcome" CHECK("__new_executions"."runtime_outcome" in ('normal','failed','interrupted','unknown')),
	CONSTRAINT "failure_phase" CHECK("__new_executions"."failure_phase" in ('preparation','execution','delivery','workspace')),
	CONSTRAINT "failed_execution_phase" CHECK("__new_executions"."state" <> 'Failed' or "__new_executions"."failure_phase" is not null),
	CONSTRAINT "cancelled_before_start" CHECK("__new_executions"."state" <> 'Cancelled' or "__new_executions"."started_at" is null)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_executions`("id", "task_id", "session_id", "turn_id", "attempt_no", "state", "runtime_outcome", "failure_phase", "error_code", "stop_reason", "stop_requested_at", "revision", "created_at", "deadline_at", "started_at", "runtime_ended_at", "finished_at") SELECT "id", "task_id", "session_id", "turn_id", "attempt_no", "state", "runtime_outcome", "failure_phase", "error_code", "stop_reason", "stop_requested_at", "revision", "created_at", "deadline_at", "started_at", "runtime_ended_at", "finished_at" FROM `executions`;--> statement-breakpoint
DROP TABLE `executions`;--> statement-breakpoint
ALTER TABLE `__new_executions` RENAME TO `executions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_attempt` ON `executions` (`turn_id`) WHERE "executions"."state" in ('Queued','Preparing','Starting',
    'Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing');--> statement-breakpoint
CREATE INDEX `execution_queue` ON `executions` (`state`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `executions_turn_id_attempt_no_unique` ON `executions` (`turn_id`,`attempt_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_session_id_unique` ON `executions` (`id`,`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_task_id_unique` ON `executions` (`id`,`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_turn_id_unique` ON `executions` (`id`,`turn_id`);--> statement-breakpoint
CREATE TABLE `__new_slot_holds` (
	`lease_id` text NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_id` text NOT NULL,
	`slot_no` integer NOT NULL,
	`released_at` integer,
	PRIMARY KEY(`lease_id`, `scope_kind`),
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "slot_scope_kind" CHECK("__new_slot_holds"."scope_kind" in ('system','workspace','engine','directory')),
	CONSTRAINT "slot_scope_id" CHECK(length(trim("__new_slot_holds"."scope_id")) between 1 and 512),
	CONSTRAINT "slot_no" CHECK("__new_slot_holds"."slot_no" >= 1)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_slot_holds`("lease_id", "scope_kind", "scope_id", "slot_no", "released_at") SELECT "lease_id", "scope_kind", "scope_id", "slot_no", "released_at" FROM `slot_holds`;--> statement-breakpoint
DROP TABLE `slot_holds`;--> statement-breakpoint
ALTER TABLE `__new_slot_holds` RENAME TO `slot_holds`;--> statement-breakpoint
CREATE UNIQUE INDEX `occupied_slot` ON `slot_holds` (`scope_kind`,`scope_id`,`slot_no`) WHERE "slot_holds"."released_at" is null;