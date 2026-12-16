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
	CONSTRAINT "failure_phase" CHECK("__new_executions"."failure_phase" in ('preparation','execution','delivery')),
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
ALTER TABLE `events` ADD `attempt_no` integer DEFAULT 1 NOT NULL;