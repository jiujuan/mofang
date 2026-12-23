PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`archived_at` integer,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspace_name" CHECK(length(trim("__new_workspaces"."name")) between 1 and 64),
	CONSTRAINT "workspace_default" CHECK("__new_workspaces"."is_default" in (0, 1)),
	CONSTRAINT "workspace_archive_time" CHECK("__new_workspaces"."archived_at" is null or "__new_workspaces"."archived_at" >= "__new_workspaces"."created_at"),
	CONSTRAINT "workspace_revision" CHECK("__new_workspaces"."revision" > 0)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_workspaces`("id", "owner_id", "name", "is_default", "revision", "created_at", "updated_at") SELECT "id", "owner_id", "name", "is_default", "revision", "created_at", "updated_at" FROM `workspaces`;--> statement-breakpoint
DROP TABLE `workspaces`;--> statement-breakpoint
ALTER TABLE `__new_workspaces` RENAME TO `workspaces`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `one_default_workspace` ON `workspaces` (`owner_id`) WHERE "workspaces"."is_default" = 1;--> statement-breakpoint
CREATE INDEX `workspaces_by_owner` ON `workspaces` (`owner_id`,`is_default`,`created_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_id_owner_id_unique` ON `workspaces` (`id`,`owner_id`);