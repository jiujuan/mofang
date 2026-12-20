CREATE TABLE `turn_workspaces` (
	`execution_id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`baseline_ref` text NOT NULL,
	`work_root` text NOT NULL,
	`execution_root` text NOT NULL,
	`inputs_root` text NOT NULL,
	`output_root` text NOT NULL,
	`access_mode` text NOT NULL,
	`status` text DEFAULT 'preparing' NOT NULL,
	`sealed_ref` text,
	`sealed_digest` text,
	`error_code` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`settled_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`,`task_id`) REFERENCES `executions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`,`turn_id`) REFERENCES `executions`(`id`,`turn_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `task_workspaces`(`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`turn_id`,`task_id`) REFERENCES `turns`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "turn_workspace_access_mode" CHECK("turn_workspaces"."access_mode" in ('read_only','workspace_write')),
	CONSTRAINT "turn_workspace_status" CHECK("turn_workspaces"."status" in ('preparing','prepared','sealed','restored','failed','unknown','cleaned')),
	CONSTRAINT "turn_workspace_paths" CHECK(length(trim("turn_workspaces"."baseline_ref")) between 1 and 128
    and length(trim("turn_workspaces"."work_root")) between 1 and 4096
    and length(trim("turn_workspaces"."execution_root")) between 1 and 4096
    and length(trim("turn_workspaces"."inputs_root")) between 1 and 4096
    and length(trim("turn_workspaces"."output_root")) between 1 and 4096),
	CONSTRAINT "turn_workspace_sealed_digest" CHECK("turn_workspaces"."sealed_digest" is null or (length("turn_workspaces"."sealed_digest") = 64
    and lower("turn_workspaces"."sealed_digest") not glob '*[^0-9a-f]*')),
	CONSTRAINT "turn_workspace_times" CHECK("turn_workspaces"."updated_at" >= "turn_workspaces"."created_at"
    and ("turn_workspaces"."settled_at" is null or "turn_workspaces"."settled_at" >= "turn_workspaces"."created_at"))
) STRICT;
--> statement-breakpoint
CREATE INDEX `turn_workspaces_by_task` ON `turn_workspaces` (`task_id`,`created_at`);