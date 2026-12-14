CREATE TABLE `agent_bindings` (
	`agent_version_id` text NOT NULL,
	`kind` text NOT NULL,
	`catalog_version_id` text NOT NULL,
	PRIMARY KEY(`agent_version_id`, `catalog_version_id`),
	FOREIGN KEY (`agent_version_id`) REFERENCES `agent_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`catalog_version_id`,`kind`) REFERENCES `catalog_versions`(`id`,`kind`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `single_binding` ON `agent_bindings` (`agent_version_id`,`kind`) WHERE "agent_bindings"."kind" in ('profile', 'model');--> statement-breakpoint
CREATE TABLE `agent_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`version_no` integer NOT NULL,
	`name` text NOT NULL,
	`spec_json` text NOT NULL,
	`delivery_spec_json` text NOT NULL,
	`digest` text NOT NULL,
	`published_by` text NOT NULL,
	`published_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`published_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_version_no" CHECK("agent_versions"."version_no" > 0),
	CONSTRAINT "agent_version_spec" CHECK(json_valid("agent_versions"."spec_json") and json_valid("agent_versions"."delivery_spec_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_versions_agent_id_version_no_unique` ON `agent_versions` (`agent_id`,`version_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_versions_id_agent_id_unique` ON `agent_versions` (`id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`status` text NOT NULL,
	`current_version_id` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_version_id`,`id`) REFERENCES `agent_versions`(`id`,`agent_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_status" CHECK("agents"."status" in ('draft', 'active', 'disabled', 'archived')),
	CONSTRAINT "active_agent_version" CHECK("agents"."status" <> 'active' or "agents"."current_version_id" is not null)
) STRICT;
--> statement-breakpoint
CREATE TABLE `catalog_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'enabled' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "catalog_entry_kind" CHECK("catalog_entries"."kind" in ('profile', 'model', 'tool', 'skill')),
	CONSTRAINT "catalog_entry_status" CHECK("catalog_entries"."status" in ('enabled', 'disabled'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_entries_id_kind_unique` ON `catalog_entries` (`id`,`kind`);--> statement-breakpoint
CREATE TABLE `catalog_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`entry_id` text NOT NULL,
	`kind` text NOT NULL,
	`version_no` integer NOT NULL,
	`spec_json` text NOT NULL,
	`digest` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_id`,`kind`) REFERENCES `catalog_entries`(`id`,`kind`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "catalog_version_no" CHECK("catalog_versions"."version_no" > 0),
	CONSTRAINT "catalog_version_spec" CHECK(json_valid("catalog_versions"."spec_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_versions_entry_id_version_no_unique` ON `catalog_versions` (`entry_id`,`version_no`);--> statement-breakpoint
CREATE UNIQUE INDEX `catalog_versions_id_kind_unique` ON `catalog_versions` (`id`,`kind`);--> statement-breakpoint
CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`attempt_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`item_id` text NOT NULL,
	`source_file_id` text NOT NULL,
	`source_event_id` text NOT NULL,
	`sha256` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`object_ref` text NOT NULL,
	`validation_json` text NOT NULL,
	`availability` text NOT NULL,
	`registered_at` integer NOT NULL,
	`expires_at` integer,
	`purged_at` integer,
	FOREIGN KEY (`attempt_id`,`execution_id`,`item_id`,`source_file_id`,`sha256`,`source_event_id`) REFERENCES `delivery_attempts`(`id`,`execution_id`,`item_id`,`source_file_id`,`sha256`,`source_event_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "artifact_validation" CHECK("artifacts"."size_bytes" >= 0 and json_valid("artifacts"."validation_json")),
	CONSTRAINT "artifact_availability" CHECK("artifacts"."availability" in ('available','expired','unavailable','quarantined'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_attempt_id_unique` ON `artifacts` (`attempt_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_object_ref_unique` ON `artifacts` (`object_ref`);--> statement-breakpoint
CREATE INDEX `artifacts_by_item` ON `artifacts` (`item_id`,`availability`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_execution_id_source_file_id_unique` ON `artifacts` (`execution_id`,`source_file_id`);--> statement-breakpoint
CREATE TABLE `delivery_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`item_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`source_event_id` text NOT NULL,
	`source_file_id` text NOT NULL,
	`source_ref` text NOT NULL,
	`sha256` text NOT NULL,
	`attempt_no` integer NOT NULL,
	`retry_of` text,
	`trigger_kind` text NOT NULL,
	`status` text NOT NULL,
	`error_code` text,
	`protected_until` integer,
	`source_purged_at` integer,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`item_id`,`task_id`) REFERENCES `delivery_items`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`,`task_id`) REFERENCES `executions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_event_id`,`execution_id`) REFERENCES `events`(`id`,`execution_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retry_of`,`execution_id`,`item_id`,`source_file_id`,`sha256`,`source_event_id`) REFERENCES `delivery_attempts`(`id`,`execution_id`,`item_id`,`source_file_id`,`sha256`,`source_event_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "delivery_attempt_status" CHECK("delivery_attempts"."status" in ('queued','uploading','failed','verified')),
	CONSTRAINT "delivery_attempt_digest" CHECK(length("delivery_attempts"."sha256") = 64 and lower("delivery_attempts"."sha256") not glob '*[^0-9a-f]*'),
	CONSTRAINT "delivery_attempt_retry" CHECK(("delivery_attempts"."trigger_kind" = 'initial' and "delivery_attempts"."retry_of" is null and "delivery_attempts"."attempt_no" = 1)
    or ("delivery_attempts"."trigger_kind" in ('automatic','manual') and "delivery_attempts"."retry_of" is not null and "delivery_attempts"."retry_of" <> "delivery_attempts"."id"
      and "delivery_attempts"."attempt_no" > 1))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `one_upload` ON `delivery_attempts` (`execution_id`,`source_file_id`) WHERE "delivery_attempts"."status" in ('queued','uploading');--> statement-breakpoint
CREATE INDEX `delivery_history` ON `delivery_attempts` (`item_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_attempts_id_execution_id_item_id_source_file_id_sha256_source_event_id_unique` ON `delivery_attempts` (`id`,`execution_id`,`item_id`,`source_file_id`,`sha256`,`source_event_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_attempts_execution_id_source_file_id_attempt_no_unique` ON `delivery_attempts` (`execution_id`,`source_file_id`,`attempt_no`);--> statement-breakpoint
CREATE TABLE `delivery_items` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`item_key` text NOT NULL,
	`required` integer NOT NULL,
	`min_count` integer NOT NULL,
	`max_count` integer NOT NULL,
	`rule_json` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reason_code` text,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "delivery_item_status" CHECK("delivery_items"."status" in ('pending','checking','missing','invalid','transferring',
    'transfer_failed','verified')),
	CONSTRAINT "delivery_item_rule" CHECK("delivery_items"."required" in (0,1) and "delivery_items"."min_count" >= "delivery_items"."required"
    and "delivery_items"."max_count" >= max(1,"delivery_items"."min_count") and "delivery_items"."revision" > 0 and json_valid("delivery_items"."rule_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_items_task_id_item_key_unique` ON `delivery_items` (`task_id`,`item_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_items_id_task_id_unique` ON `delivery_items` (`id`,`task_id`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`task_revision` integer NOT NULL,
	`event_version` integer DEFAULT 1 NOT NULL,
	`event_type` text NOT NULL,
	`source` text NOT NULL,
	`source_key` text NOT NULL,
	`payload_json` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`received_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`,`session_id`) REFERENCES `executions`(`id`,`session_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "event_source" CHECK("events"."source" in ('platform','adapter','collector')),
	CONSTRAINT "event_payload" CHECK("events"."sequence" > 0 and "events"."task_revision" > 0 and "events"."event_version" > 0
    and json_valid("events"."payload_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `events_session_id_sequence_unique` ON `events` (`session_id`,`sequence`);--> statement-breakpoint
CREATE UNIQUE INDEX `events_session_id_source_source_key_unique` ON `events` (`session_id`,`source`,`source_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `events_id_execution_id_unique` ON `events` (`id`,`execution_id`);--> statement-breakpoint
CREATE TABLE `commands` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`kind` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`phase` text DEFAULT 'pending' NOT NULL,
	`generation` text,
	`payload_json` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	`accepted_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "command_kind" CHECK("commands"."kind" in ('start','interrupt','inspect','close')),
	CONSTRAINT "command_phase" CHECK("commands"."phase" in ('pending','claimed','sending','accepted','uncertain','voided','rejected','settled')),
	CONSTRAINT "command_payload" CHECK("commands"."revision" > 0 and json_valid("commands"."payload_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `once_per_execution` ON `commands` (`execution_id`,`kind`) WHERE "commands"."kind" in ('start','interrupt');--> statement-breakpoint
CREATE INDEX `pending_commands` ON `commands` (`phase`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `commands_execution_id_kind_dedupe_key_unique` ON `commands` (`execution_id`,`kind`,`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `commands_id_execution_id_unique` ON `commands` (`id`,`execution_id`);--> statement-breakpoint
CREATE TABLE `executions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`session_id` text NOT NULL,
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
	FOREIGN KEY (`session_id`,`task_id`) REFERENCES `sessions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "execution_attempt" CHECK("executions"."attempt_no" = 1 and "executions"."revision" > 0),
	CONSTRAINT "execution_state" CHECK("executions"."state" in ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing','Cancelled','Interrupted',
    'TimedOut','Failed','Succeeded')),
	CONSTRAINT "runtime_outcome" CHECK("executions"."runtime_outcome" in ('normal','failed','interrupted','unknown')),
	CONSTRAINT "failure_phase" CHECK("executions"."failure_phase" in ('preparation','execution','delivery')),
	CONSTRAINT "failed_execution_phase" CHECK("executions"."state" <> 'Failed' or "executions"."failure_phase" is not null),
	CONSTRAINT "cancelled_before_start" CHECK("executions"."state" <> 'Cancelled' or "executions"."started_at" is null)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_task_id_unique` ON `executions` (`task_id`);--> statement-breakpoint
CREATE INDEX `execution_queue` ON `executions` (`state`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `one_occupied_execution_slot` ON `executions` ((1)) WHERE "executions"."state" in (
    'Preparing','Starting','Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing');--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_session_id_unique` ON `executions` (`id`,`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_task_id_unique` ON `executions` (`id`,`task_id`);--> statement-breakpoint
CREATE TABLE `receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`command_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`generation` text NOT NULL,
	`source_key` text NOT NULL,
	`accepted` integer,
	`confirmed_stopped` integer,
	`native_identity` text,
	`evidence_json` text NOT NULL,
	`received_at` integer NOT NULL,
	FOREIGN KEY (`command_id`,`execution_id`) REFERENCES `commands`(`id`,`execution_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "receipt_flags" CHECK("receipts"."accepted" in (0,1) and "receipts"."confirmed_stopped" in (0,1)),
	CONSTRAINT "receipt_evidence" CHECK(json_valid("receipts"."evidence_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `receipts_generation_execution_id_source_key_unique` ON `receipts` (`generation`,`execution_id`,`source_key`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`last_sequence` integer DEFAULT 0 NOT NULL,
	`replay_floor` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "session_sequence" CHECK("sessions"."last_sequence" >= 0 and "sessions"."replay_floor" between 1 and ("sessions"."last_sequence" + 1))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_task_id_unique` ON `sessions` (`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_id_task_id_unique` ON `sessions` (`id`,`task_id`);--> statement-breakpoint
CREATE TABLE `snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`kind` text NOT NULL,
	`sequence` integer NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`content_json` text NOT NULL,
	`digest` text NOT NULL,
	`captured_at` integer NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "snapshot_kind" CHECK("snapshots"."kind" in ('spec','context','policy','environment')),
	CONSTRAINT "snapshot_content" CHECK("snapshots"."sequence" > 0 and "snapshots"."schema_version" > 0 and json_valid("snapshots"."content_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `one_fixed_snapshot` ON `snapshots` (`execution_id`,`kind`) WHERE "snapshots"."kind" in ('spec','context');--> statement-breakpoint
CREATE UNIQUE INDEX `snapshots_execution_id_kind_sequence_unique` ON `snapshots` (`execution_id`,`kind`,`sequence`);--> statement-breakpoint
CREATE TABLE `local_identity` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`credential_ref` text,
	`public_key` text,
	CONSTRAINT "local_identity_singleton" CHECK("local_identity"."singleton" = 1),
	CONSTRAINT "local_identity_key" CHECK(("local_identity"."credential_ref" is null and "local_identity"."public_key" is null)
    or ("local_identity"."credential_ref" is not null and "local_identity"."public_key" is not null and length("local_identity"."public_key") = 60))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `local_identity_instance_id_unique` ON `local_identity` (`instance_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `local_identity_credential_ref_unique` ON `local_identity` (`credential_ref`);--> statement-breakpoint
CREATE TABLE `user_roles` (
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`assigned_by` text NOT NULL,
	`assigned_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `role`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "user_role" CHECK("user_roles"."role" in ('Admin', 'Builder', 'Member', 'Approver'))
) STRICT;
--> statement-breakpoint
CREATE TABLE `requests` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`operation` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`resource_id` text NOT NULL,
	`receipt_json` text NOT NULL,
	`accepted_at` integer NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "request_receipt" CHECK(json_valid("requests"."receipt_json"))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `requests_actor_id_operation_idempotency_key_unique` ON `requests` (`actor_id`,`operation`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `requests_id_actor_id_unique` ON `requests` (`id`,`actor_id`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`agent_version_id` text NOT NULL,
	`goal` text NOT NULL,
	`instructions` text,
	`result` text DEFAULT 'pending' NOT NULL,
	`diagnostic_id` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`accepted_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`delivered_at` integer,
	FOREIGN KEY (`agent_version_id`) REFERENCES `agent_versions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`request_id`,`owner_id`) REFERENCES `requests`(`id`,`actor_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`,`owner_id`) REFERENCES `workspaces`(`id`,`owner_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_goal" CHECK(length(trim("tasks"."goal")) between 1 and 8000),
	CONSTRAINT "task_result" CHECK("tasks"."result" in ('pending','cancelled','interrupted','timed_out',
    'execution_failed','delivery_failed','delivered')),
	CONSTRAINT "task_revision" CHECK("tasks"."revision" > 0)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_request_id_unique` ON `tasks` (`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_diagnostic_id_unique` ON `tasks` (`diagnostic_id`);--> statement-breakpoint
CREATE INDEX `tasks_recent` ON `tasks` (`owner_id`,`workspace_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_name" CHECK(length(trim("workspaces"."name")) between 1 and 64),
	CONSTRAINT "workspace_default" CHECK("workspaces"."is_default" in (0, 1)),
	CONSTRAINT "workspace_revision" CHECK("workspaces"."revision" > 0)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `one_default_workspace` ON `workspaces` (`owner_id`) WHERE "workspaces"."is_default" = 1;--> statement-breakpoint
CREATE INDEX `workspaces_by_owner` ON `workspaces` (`owner_id`,`is_default`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_id_owner_id_unique` ON `workspaces` (`id`,`owner_id`);