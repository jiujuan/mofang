CREATE TABLE `workspace_apply_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`changeset_id` text NOT NULL,
	`lease_id` text NOT NULL,
	`confirmed_revision` integer NOT NULL,
	`preview_digest` text NOT NULL,
	`plan_ref` text NOT NULL,
	`status` text NOT NULL,
	`writer_id` text NOT NULL,
	`writer_released_at` integer,
	`error_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`changeset_id`) REFERENCES `workspace_changesets`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_apply_operation_status" CHECK("workspace_apply_operations"."status" in ('queued','applying','recovery_required','completed','closed')),
	CONSTRAINT "workspace_apply_operation_content" CHECK("workspace_apply_operations"."confirmed_revision" > 0
    and length("workspace_apply_operations"."preview_digest") = 64 and lower("workspace_apply_operations"."preview_digest") not glob '*[^0-9a-f]*'
    and length(trim("workspace_apply_operations"."plan_ref")) between 1 and 1024
    and length(trim("workspace_apply_operations"."writer_id")) between 1 and 512
    and ("workspace_apply_operations"."writer_released_at" is null or "workspace_apply_operations"."writer_released_at" >= "workspace_apply_operations"."created_at"))
) STRICT;
--> statement-breakpoint
CREATE INDEX `workspace_apply_by_changeset` ON `workspace_apply_operations` (`changeset_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_apply_one_active` ON `workspace_apply_operations` (`changeset_id`) WHERE "workspace_apply_operations"."status" in ('queued','applying','recovery_required');--> statement-breakpoint
CREATE TABLE `workspace_apply_steps` (
	`operation_id` text NOT NULL,
	`step_no` integer NOT NULL,
	`path` text NOT NULL,
	`action` text NOT NULL,
	`expected_before` text,
	`expected_after` text,
	`target_path` text,
	`actual_digest` text,
	`status` text NOT NULL,
	`error_code` text,
	PRIMARY KEY(`operation_id`, `step_no`),
	FOREIGN KEY (`operation_id`) REFERENCES `workspace_apply_operations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_apply_step_action" CHECK("workspace_apply_steps"."action" in ('create','overwrite','delete','keep_both','skip')),
	CONSTRAINT "workspace_apply_step_status" CHECK("workspace_apply_steps"."status" in ('ready','writing','applied','skipped','unknown','failed')),
	CONSTRAINT "workspace_apply_step_path" CHECK(length("workspace_apply_steps"."path") between 1 and 1024
    and ("workspace_apply_steps"."expected_before" is null or length("workspace_apply_steps"."expected_before") = 64)
    and ("workspace_apply_steps"."expected_after" is null or length("workspace_apply_steps"."expected_after") = 64)
    and ("workspace_apply_steps"."actual_digest" is null or length("workspace_apply_steps"."actual_digest") = 64))
) STRICT;
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workspace_changesets` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`task_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`predecessor_id` text,
	`manifest_ref` text,
	`manifest_digest` text,
	`baseline_ref` text,
	`directory_version_id` text,
	`trust_revision` integer,
	`status` text NOT NULL,
	`summary_json` text NOT NULL,
	`conflicts_json` text,
	`reason_code` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`applied_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`,`task_id`) REFERENCES `executions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`,`turn_id`) REFERENCES `executions`(`id`,`turn_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task_workspaces`(`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`turn_id`,`task_id`) REFERENCES `turns`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`directory_version_id`) REFERENCES `workspace_directory_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_changeset_status" CHECK("__new_workspace_changesets"."status" in ('pending','conflicted','applying','recovery_required',
    'applied','discarded','superseded','expired','failed')),
	CONSTRAINT "workspace_changeset_content" CHECK("__new_workspace_changesets"."revision" > 0 and json_valid("__new_workspace_changesets"."summary_json")
    and ("__new_workspace_changesets"."conflicts_json" is null or json_valid("__new_workspace_changesets"."conflicts_json"))),
	CONSTRAINT "workspace_changeset_evidence" CHECK(("__new_workspace_changesets"."manifest_digest" is null or (length("__new_workspace_changesets"."manifest_digest") = 64
    and lower("__new_workspace_changesets"."manifest_digest") not glob '*[^0-9a-f]*'))
    and ("__new_workspace_changesets"."trust_revision" is null or "__new_workspace_changesets"."trust_revision" > 0)
    and ("__new_workspace_changesets"."predecessor_id" is null or "__new_workspace_changesets"."predecessor_id" <> "__new_workspace_changesets"."id"))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_workspace_changesets`("id", "execution_id", "task_id", "turn_id", "predecessor_id", "manifest_ref", "manifest_digest", "baseline_ref", "directory_version_id", "trust_revision", "status", "summary_json", "conflicts_json", "reason_code", "revision", "applied_at", "created_at", "updated_at") SELECT "id", "execution_id", "task_id", "turn_id", NULL, NULL, NULL, NULL, NULL, NULL, "status", "summary_json", "conflicts_json", NULL, "revision", "applied_at", "created_at", "updated_at" FROM `workspace_changesets`;--> statement-breakpoint
DROP TABLE `workspace_changesets`;--> statement-breakpoint
ALTER TABLE `__new_workspace_changesets` RENAME TO `workspace_changesets`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_changesets_execution_id_unique` ON `workspace_changesets` (`execution_id`);--> statement-breakpoint
CREATE INDEX `workspace_changesets_by_task` ON `workspace_changesets` (`task_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `workspace_changesets_by_predecessor` ON `workspace_changesets` (`predecessor_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_changesets_id_task_id_unique` ON `workspace_changesets` (`id`,`task_id`);