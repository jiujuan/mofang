CREATE TABLE `agent_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`responsibility` text NOT NULL,
	`instructions` text NOT NULL,
	`profile_version_id` text,
	`model_policy_version_id` text,
	`delivery_spec_json` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_draft_revision" CHECK("agent_drafts"."revision" > 0),
	CONSTRAINT "agent_draft_delivery" CHECK(json_valid("agent_drafts"."delivery_spec_json")),
	CONSTRAINT "agent_draft_text" CHECK(length("agent_drafts"."name") <= 128 and length("agent_drafts"."responsibility") <= 4096
    and length("agent_drafts"."instructions") <= 32768),
	CONSTRAINT "agent_draft_times" CHECK("agent_drafts"."updated_at" >= "agent_drafts"."created_at")
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_single_draft` ON `agent_drafts` (`agent_id`);--> statement-breakpoint
CREATE INDEX `agent_drafts_by_owner` ON `agent_drafts` (`owner_id`);--> statement-breakpoint
ALTER TABLE `agent_versions` ADD `responsibility` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_versions` ADD `instructions` text DEFAULT '' NOT NULL;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`status` text NOT NULL,
	`current_version_id` text,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`disabled_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`current_version_id`,`id`) REFERENCES `agent_versions`(`id`,`agent_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_status" CHECK("__new_agents"."status" in ('draft', 'active', 'disabled', 'archived')),
	CONSTRAINT "active_agent_version" CHECK("__new_agents"."status" <> 'active' or "__new_agents"."current_version_id" is not null),
	CONSTRAINT "agent_disabled_at" CHECK(("__new_agents"."status" = 'disabled') = ("__new_agents"."disabled_at" is not null))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_agents`("id", "owner_id", "status", "current_version_id", "revision", "created_at", "disabled_at") SELECT "id", "owner_id", "status", "current_version_id", "revision", "created_at", CASE WHEN "status" = 'disabled' THEN "created_at" ELSE NULL END FROM `agents`;--> statement-breakpoint
DROP TABLE `agents`;--> statement-breakpoint
ALTER TABLE `__new_agents` RENAME TO `agents`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
