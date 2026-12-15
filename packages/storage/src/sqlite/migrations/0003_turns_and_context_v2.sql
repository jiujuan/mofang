
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
CREATE TABLE `turns` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`session_id` text NOT NULL,
	`turn_no` integer NOT NULL,
	`request_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `requests`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`session_id`,`task_id`) REFERENCES `sessions`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "turn_no" CHECK("turns"."turn_no" >= 1),
	CONSTRAINT "turn_status" CHECK("turns"."status" in ('pending','awaiting_input','cancelled','interrupted','timed_out',
  'execution_failed','delivery_failed','delivered'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_request_id_unique` ON `turns` (`request_id`) ;
--> statement-breakpoint
CREATE INDEX `turns_by_task` ON `turns` (`task_id`,`turn_no`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_session_id_turn_no_unique` ON `turns` (`session_id`,`turn_no`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_id_task_id_unique` ON `turns` (`id`,`task_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_id_session_id_unique` ON `turns` (`id`,`session_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_id_session_id_task_id_unique` ON `turns` (`id`,`session_id`,`task_id`) ;
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`turn_id` text NOT NULL,
	`role` text NOT NULL,
	`content` text NOT NULL,
	`sequence` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`turn_id`,`session_id`) REFERENCES `turns`(`id`,`session_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "message_role" CHECK("messages"."role" in ('user','assistant')),
	CONSTRAINT "message_sequence" CHECK("messages"."sequence" > 0)
) STRICT;
--> statement-breakpoint
CREATE INDEX `messages_by_session` ON `messages` (`session_id`,`sequence`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_turn_id_role_unique` ON `messages` (`turn_id`,`role`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_session_id_sequence_unique` ON `messages` (`session_id`,`sequence`) ;
--> statement-breakpoint
CREATE TABLE `turn_inputs` (
	`turn_id` text NOT NULL,
	`task_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`input_id` text NOT NULL,
	`position` integer NOT NULL,
	`name_key` text,
	`sha256` text,
	PRIMARY KEY(`turn_id`, `input_id`),
	FOREIGN KEY (`turn_id`,`task_id`) REFERENCES `turns`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`,`workspace_id`) REFERENCES `tasks`(`id`,`workspace_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "turn_input_position" CHECK("turn_inputs"."position" >= 0),
	CONSTRAINT "turn_input_name" CHECK("turn_inputs"."name_key" is null or length(trim("turn_inputs"."name_key")) between 1 and 255),
	CONSTRAINT "turn_input_digest" CHECK("turn_inputs"."sha256" is null or (length("turn_inputs"."sha256") = 64
    and lower("turn_inputs"."sha256") not glob '*[^0-9a-f]*'))
) STRICT;
--> statement-breakpoint
CREATE INDEX `input_usage` ON `turn_inputs` (`input_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turn_inputs_turn_id_position_unique` ON `turn_inputs` (`turn_id`,`position`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `turn_inputs_turn_id_name_key_unique` ON `turn_inputs` (`turn_id`,`name_key`) ;
--> statement-breakpoint
CREATE TABLE `__new_tasks` (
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
	CONSTRAINT "task_goal" CHECK(length(trim("__new_tasks"."goal")) between 1 and 8000),
	CONSTRAINT "task_result" CHECK("__new_tasks"."result" in ('pending','awaiting_input','cancelled','interrupted','timed_out',
    'execution_failed','delivery_failed','delivered')),
	CONSTRAINT "task_revision" CHECK("__new_tasks"."revision" > 0)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_tasks`("id", "request_id", "owner_id", "workspace_id", "agent_version_id", "goal", "instructions", "result", "diagnostic_id", "revision", "accepted_at", "updated_at", "delivered_at")
SELECT "id", "request_id", "owner_id", "workspace_id", "agent_version_id", "goal", "instructions", "result", "diagnostic_id", "revision", "accepted_at", "updated_at", "delivered_at" FROM `tasks`;
--> statement-breakpoint
DROP TABLE `tasks`;
--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_request_id_unique` ON `tasks` (`request_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_diagnostic_id_unique` ON `tasks` (`diagnostic_id`) ;
--> statement-breakpoint
CREATE INDEX `tasks_recent` ON `tasks` (`owner_id`,`workspace_id`,`updated_at`,`id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_id_workspace_id_unique` ON `tasks` (`id`,`workspace_id`) ;
--> statement-breakpoint
INSERT OR IGNORE INTO `turns` ("id", "task_id", "session_id", "turn_no", "request_id", "status", "created_at")
SELECT t."id" || '-turn-1', t."id", s."id", 1, t."request_id", t."result", t."accepted_at"
FROM `tasks` t JOIN `sessions` s ON s."task_id" = t."id"
WHERE NOT EXISTS (SELECT 1 FROM `turns` u WHERE u."task_id" = t."id" AND u."turn_no" = 1) ;
--> statement-breakpoint
INSERT OR IGNORE INTO `messages` ("id", "session_id", "turn_id", "role", "content", "sequence", "created_at")
SELECT u."id" || '-user', u."session_id", u."id", 'user',
  CASE WHEN t."instructions" IS NULL OR trim(t."instructions") = '' THEN t."goal"
       ELSE t."goal" || char(10) || t."instructions" END,
  (u."turn_no" * 2) - 1, t."accepted_at"
FROM `turns` u JOIN `tasks` t ON t."id" = u."task_id"
WHERE NOT EXISTS (SELECT 1 FROM `messages` m WHERE m."turn_id" = u."id" AND m."role" = 'user') ;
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
	CONSTRAINT "execution_attempt" CHECK("__new_executions"."attempt_no" = 1 and "__new_executions"."revision" > 0),
	CONSTRAINT "execution_state" CHECK("__new_executions"."state" in ('Queued','Preparing','Starting','Running','WaitingApproval',
    'Interrupting','Recovering','Unknown','NeedsAttention','Finalizing','Cancelled','Interrupted',
    'TimedOut','Failed','Succeeded')),
	CONSTRAINT "runtime_outcome" CHECK("__new_executions"."runtime_outcome" in ('normal','failed','interrupted','unknown')),
	CONSTRAINT "failure_phase" CHECK("__new_executions"."failure_phase" in ('preparation','execution','delivery')),
	CONSTRAINT "failed_execution_phase" CHECK("__new_executions"."state" <> 'Failed' or "__new_executions"."failure_phase" is not null),
	CONSTRAINT "cancelled_before_start" CHECK("__new_executions"."state" <> 'Cancelled' or "__new_executions"."started_at" is null)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_executions`("id", "task_id", "session_id", "turn_id", "attempt_no", "state", "runtime_outcome", "failure_phase", "error_code", "stop_reason", "stop_requested_at", "revision", "created_at", "deadline_at", "started_at", "runtime_ended_at", "finished_at")
SELECT e."id", e."task_id", e."session_id", u."id", e."attempt_no", e."state", e."runtime_outcome", e."failure_phase", e."error_code", e."stop_reason", e."stop_requested_at", e."revision", e."created_at", e."deadline_at", e."started_at", e."runtime_ended_at", e."finished_at"
FROM `executions` e JOIN `turns` u ON u."task_id" = e."task_id" AND u."turn_no" = 1;
--> statement-breakpoint
DROP TABLE `executions`;
--> statement-breakpoint
ALTER TABLE `__new_executions` RENAME TO `executions`;
--> statement-breakpoint
CREATE INDEX `execution_queue` ON `executions` (`state`,`created_at`,`id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `one_occupied_execution_slot` ON `executions` ((1)) WHERE "executions"."state" in (
    'Preparing','Starting','Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing') ;
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_turn_id_attempt_no_unique` ON `executions` (`turn_id`,`attempt_no`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_session_id_unique` ON `executions` (`id`,`session_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_task_id_unique` ON `executions` (`id`,`task_id`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `executions_id_turn_id_unique` ON `executions` (`id`,`turn_id`) ;
--> statement-breakpoint
CREATE TABLE `__new_events` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`turn_id` text NOT NULL,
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
	FOREIGN KEY (`turn_id`,`session_id`) REFERENCES `turns`(`id`,`session_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "event_source" CHECK("__new_events"."source" in ('platform','adapter','collector')),
	CONSTRAINT "event_payload" CHECK("__new_events"."sequence" > 0 and "__new_events"."task_revision" > 0 and "__new_events"."event_version" > 0
    and json_valid("__new_events"."payload_json"))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_events`("id", "session_id", "execution_id", "turn_id", "sequence", "task_revision", "event_version", "event_type", "source", "source_key", "payload_json", "occurred_at", "received_at")
SELECT ev."id", ev."session_id", ev."execution_id", ex."turn_id", ev."sequence", ev."task_revision", ev."event_version", ev."event_type", ev."source", ev."source_key", ev."payload_json", ev."occurred_at", ev."received_at"
FROM `events` ev JOIN `executions` ex ON ex."id" = ev."execution_id";
--> statement-breakpoint
DROP TABLE `events`;
--> statement-breakpoint
ALTER TABLE `__new_events` RENAME TO `events`;
--> statement-breakpoint
CREATE UNIQUE INDEX `events_session_id_sequence_unique` ON `events` (`session_id`,`sequence`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `events_session_id_source_source_key_unique` ON `events` (`session_id`,`source`,`source_key`) ;
--> statement-breakpoint
CREATE UNIQUE INDEX `events_id_execution_id_unique` ON `events` (`id`,`execution_id`) ;
--> statement-breakpoint
INSERT OR IGNORE INTO `turn_inputs` ("turn_id", "task_id", "workspace_id", "input_id", "position", "name_key", "sha256")
SELECT u."id", t."id", t."workspace_id", j."value", CAST(j."key" AS INTEGER), NULL, NULL
FROM `snapshots` sn
JOIN `executions` ex ON ex."id" = sn."execution_id"
JOIN `turns` u ON u."id" = ex."turn_id"
JOIN `tasks` t ON t."id" = u."task_id",
json_each(sn."content_json", '$.input_refs') j
WHERE sn."kind" = 'context' AND sn."sequence" = 1
  AND coalesce(json_extract(sn."content_json", '$.schema_version'), 1) = 1
  AND json_type(sn."content_json", '$.input_refs') = 'array';
--> statement-breakpoint
PRAGMA foreign_keys=ON;
