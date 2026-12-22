CREATE TABLE `workspace_directory_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`device_id` text NOT NULL,
	`kind` text NOT NULL,
	`canonical_path` text NOT NULL,
	`display_name` text NOT NULL,
	`directory_identity` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`,`owner_id`) REFERENCES `workspaces`(`id`,`owner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_directory_version_kind" CHECK("workspace_directory_versions"."kind" in ('default','selected')),
	CONSTRAINT "workspace_directory_version_identity" CHECK(length(trim("workspace_directory_versions"."device_id")) between 1 and 512
    and length(trim("workspace_directory_versions"."canonical_path")) between 1 and 4096
    and length(trim("workspace_directory_versions"."display_name")) between 1 and 255
    and length(trim("workspace_directory_versions"."directory_identity")) between 1 and 1024)
) STRICT;
--> statement-breakpoint
CREATE INDEX `workspace_directory_versions_by_identity` ON `workspace_directory_versions` (`device_id`,`directory_identity`);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_directory_versions_scope` ON `workspace_directory_versions` (`id`,`workspace_id`,`owner_id`,`device_id`);
--> statement-breakpoint
CREATE TABLE `workspace_directory_authorizations` (
	`directory_version_id` text PRIMARY KEY NOT NULL,
	`trust_state` text NOT NULL,
	`trust_revision` integer DEFAULT 1 NOT NULL,
	`availability` text DEFAULT 'available' NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`directory_version_id`) REFERENCES `workspace_directory_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_directory_trust_state" CHECK("workspace_directory_authorizations"."trust_state" in ('untrusted','trusted','revoked')),
	CONSTRAINT "workspace_directory_availability" CHECK("workspace_directory_authorizations"."availability" in ('available','missing','unavailable')),
	CONSTRAINT "workspace_directory_trust_revision" CHECK("workspace_directory_authorizations"."trust_revision" > 0)
) STRICT;
--> statement-breakpoint
-- 0014 directory rows become version + authorization rows; legacy fingerprints never match a live probe,
-- so those bindings project as untrusted until the user re-trusts or rebinds.
INSERT INTO `workspace_directory_versions`("id", "workspace_id", "owner_id", "device_id", "kind", "canonical_path", "display_name", "directory_identity", "created_at") SELECT "id", "workspace_id", "owner_id", "device_id", "kind", "canonical_path", "display_name", "fingerprint", "created_at" FROM `workspace_directories`;
--> statement-breakpoint
INSERT INTO `workspace_directory_authorizations`("directory_version_id", "trust_state", "trust_revision", "availability", "updated_at") SELECT "id", CASE "trust_state" WHEN 'trusted' THEN 'trusted' ELSE 'untrusted' END, 1, CASE "trust_state" WHEN 'missing' THEN 'missing' WHEN 'unavailable' THEN 'unavailable' ELSE 'available' END, "updated_at" FROM `workspace_directories`;
--> statement-breakpoint
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `__new_task_workspaces` (
	`task_id` text PRIMARY KEY NOT NULL,
	`directory_version_id` text NOT NULL,
	`trust_revision` integer DEFAULT 1 NOT NULL,
	`mode` text,
	`work_root` text,
	`base_ref` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`error_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`cleaned_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`directory_version_id`) REFERENCES `workspace_directory_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_workspace_trust_revision" CHECK("__new_task_workspaces"."trust_revision" > 0),
	CONSTRAINT "task_workspace_mode" CHECK("__new_task_workspaces"."mode" is null or "__new_task_workspaces"."mode" in ('worktree','staging')),
	CONSTRAINT "task_workspace_status" CHECK("__new_task_workspaces"."status" in ('pending','provisioning','ready','failed','cleaned')),
	CONSTRAINT "task_workspace_times" CHECK("__new_task_workspaces"."updated_at" >= "__new_task_workspaces"."created_at"
    and ("__new_task_workspaces"."cleaned_at" is null or "__new_task_workspaces"."cleaned_at" >= "__new_task_workspaces"."created_at"))
) STRICT;
--> statement-breakpoint
-- Retired 'direct' mode rows keep their pinned directory but lose the mode until a run re-resolves it.
INSERT INTO `__new_task_workspaces`("task_id", "directory_version_id", "trust_revision", "mode", "work_root", "base_ref", "status", "error_code", "created_at", "updated_at", "cleaned_at") SELECT "task_id", "workspace_dir_id", 1, CASE WHEN "mode" = 'direct' THEN NULL ELSE "mode" END, "work_root", "base_ref", "status", "error_code", "created_at", "updated_at", "cleaned_at" FROM `task_workspaces`;
--> statement-breakpoint
DROP TABLE `task_workspaces`;
--> statement-breakpoint
ALTER TABLE `__new_task_workspaces` RENAME TO `task_workspaces`;
--> statement-breakpoint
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
	CONSTRAINT "failure_phase" CHECK("__new_executions"."failure_phase" in ('preparation','execution','delivery')),
	CONSTRAINT "failed_execution_phase" CHECK("__new_executions"."state" <> 'Failed' or "__new_executions"."failure_phase" is not null),
	CONSTRAINT "cancelled_before_start" CHECK("__new_executions"."state" <> 'Cancelled' or "__new_executions"."started_at" is null)
) STRICT;
--> statement-breakpoint
-- 'workspace' failures join the workspace-selection stage, which lives in preparation now.
INSERT INTO `__new_executions`("id", "task_id", "session_id", "turn_id", "attempt_no", "state", "runtime_outcome", "failure_phase", "error_code", "stop_reason", "stop_requested_at", "revision", "created_at", "deadline_at", "started_at", "runtime_ended_at", "finished_at") SELECT "id", "task_id", "session_id", "turn_id", "attempt_no", "state", "runtime_outcome", CASE "failure_phase" WHEN 'workspace' THEN 'preparation' ELSE "failure_phase" END, "error_code", "stop_reason", "stop_requested_at", "revision", "created_at", "deadline_at", "started_at", "runtime_ended_at", "finished_at" FROM `executions`;
--> statement-breakpoint
DROP TABLE `executions`;
--> statement-breakpoint
ALTER TABLE `__new_executions` RENAME TO `executions`;
--> statement-breakpoint
CREATE TABLE `__new_workspace_directories` (
	`workspace_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`device_id` text NOT NULL,
	`current_directory_version_id` text NOT NULL,
	`isolation_policy` text DEFAULT 'parallel' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `device_id`),
	FOREIGN KEY (`workspace_id`,`owner_id`) REFERENCES `workspaces`(`id`,`owner_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_directory_version_id`,`workspace_id`,`owner_id`,`device_id`) REFERENCES `workspace_directory_versions`(`id`,`workspace_id`,`owner_id`,`device_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_directory_policy" CHECK("__new_workspace_directories"."isolation_policy" in ('parallel','serial')),
	CONSTRAINT "workspace_directory_revision" CHECK("__new_workspace_directories"."revision" > 0),
	CONSTRAINT "workspace_directory_times" CHECK("__new_workspace_directories"."updated_at" >= "__new_workspace_directories"."created_at")
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_workspace_directories`("workspace_id", "owner_id", "device_id", "current_directory_version_id", "isolation_policy", "revision", "created_at", "updated_at") SELECT "workspace_id", "owner_id", "device_id", "id", CASE "isolation_policy" WHEN 'direct' THEN 'parallel' ELSE "isolation_policy" END, "revision", "created_at", "updated_at" FROM `workspace_directories`;
--> statement-breakpoint
DROP TABLE `workspace_directories`;
--> statement-breakpoint
ALTER TABLE `__new_workspace_directories` RENAME TO `workspace_directories`;
--> statement-breakpoint
-- One-time five-minute grants from 0014 carry no session/purpose scope and cannot be re-issued retroactively;
-- unconsumed rows were already unusable after restart, so they are dropped instead of migrated.
DROP TABLE `directory_grants`;
--> statement-breakpoint
CREATE TABLE `directory_grants` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`device_id` text NOT NULL,
	`session_ref` text NOT NULL,
	`purpose` text NOT NULL,
	`target_workspace_id` text,
	`canonical_path` text NOT NULL,
	`directory_identity` text NOT NULL,
	`display_name` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "directory_grant_digest" CHECK(length("directory_grants"."token_hash") = 64 and lower("directory_grants"."token_hash") not glob '*[^0-9a-f]*'),
	CONSTRAINT "directory_grant_expiry" CHECK("directory_grants"."expires_at" > "directory_grants"."created_at"),
	CONSTRAINT "directory_grant_consumed" CHECK("directory_grants"."consumed_at" is null or "directory_grants"."consumed_at" >= "directory_grants"."created_at"),
	CONSTRAINT "directory_grant_purpose" CHECK("directory_grants"."purpose" in ('create','bind')),
	CONSTRAINT "directory_grant_target" CHECK(("directory_grants"."purpose" = 'create' and "directory_grants"."target_workspace_id" is null)
    or ("directory_grants"."purpose" = 'bind' and "directory_grants"."target_workspace_id" is not null)),
	CONSTRAINT "directory_grant_fields" CHECK(length(trim("directory_grants"."device_id")) between 1 and 512
    and length(trim("directory_grants"."session_ref")) between 1 and 1024
    and length(trim("directory_grants"."canonical_path")) between 1 and 4096
    and length(trim("directory_grants"."display_name")) between 1 and 255
    and length(trim("directory_grants"."directory_identity")) between 1 and 1024)
) STRICT;
--> statement-breakpoint
PRAGMA foreign_keys=ON;
--> statement-breakpoint
CREATE INDEX `task_workspaces_by_directory` ON `task_workspaces` (`directory_version_id`,`status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `one_active_attempt` ON `executions` (`turn_id`) WHERE "executions"."state" in ('Queued','Preparing','Starting',
    'Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing');
--> statement-breakpoint
CREATE INDEX `execution_queue` ON `executions` (`state`,`created_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_turn_id_attempt_no_unique` ON `executions` (`turn_id`,`attempt_no`);
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_session_id_unique` ON `executions` (`id`,`session_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_task_id_unique` ON `executions` (`id`,`task_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_turn_id_unique` ON `executions` (`id`,`turn_id`);
--> statement-breakpoint
CREATE INDEX `directory_grants_by_owner` ON `directory_grants` (`owner_id`,`device_id`);
--> statement-breakpoint
CREATE INDEX `workspace_directories_by_owner` ON `workspace_directories` (`owner_id`,`device_id`);
