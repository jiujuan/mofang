CREATE TABLE `runtime_session_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`runtime` text NOT NULL,
	`native_session_id` text NOT NULL,
	`bound_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "binding_runtime" CHECK("runtime_session_bindings"."runtime" in ('pi','codex')),
	CONSTRAINT "binding_native_session" CHECK(length(trim("runtime_session_bindings"."native_session_id")) between 1 and 512),
	CONSTRAINT "binding_interval" CHECK("runtime_session_bindings"."ended_at" is null or "runtime_session_bindings"."ended_at" >= "runtime_session_bindings"."bound_at")
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `current_binding` ON `runtime_session_bindings` (`execution_id`) WHERE "runtime_session_bindings"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `native_binding` ON `runtime_session_bindings` (`runtime`,`native_session_id`) WHERE "runtime_session_bindings"."ended_at" is null;--> statement-breakpoint
CREATE INDEX `session_bindings_by_execution` ON `runtime_session_bindings` (`execution_id`,`bound_at`);--> statement-breakpoint
CREATE TABLE `input_refs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`name` text NOT NULL,
	`object_ref` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`purged_at` integer,
	FOREIGN KEY (`workspace_id`,`owner_id`) REFERENCES `workspaces`(`id`,`owner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "input_ref_version" CHECK("input_refs"."version" > 0),
	CONSTRAINT "input_ref_name" CHECK(length(trim("input_refs"."name")) between 1 and 255),
	CONSTRAINT "input_ref_media_type" CHECK(length(trim("input_refs"."media_type")) between 1 and 127),
	CONSTRAINT "input_ref_size" CHECK("input_refs"."size_bytes" >= 0 and "input_refs"."size_bytes" <= 1000000000),
	CONSTRAINT "input_ref_digest" CHECK(length("input_refs"."sha256") = 64 and lower("input_refs"."sha256") not glob '*[^0-9a-f]*'),
	CONSTRAINT "input_ref_expiry" CHECK("input_refs"."expires_at" > "input_refs"."created_at"),
	CONSTRAINT "input_ref_purged" CHECK("input_refs"."purged_at" is null or "input_refs"."purged_at" >= "input_refs"."created_at")
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `input_refs_object_ref_unique` ON `input_refs` (`object_ref`);--> statement-breakpoint
CREATE INDEX `input_expiry` ON `input_refs` (`expires_at`) WHERE "input_refs"."purged_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `input_refs_id_workspace_id_unique` ON `input_refs` (`id`,`workspace_id`);