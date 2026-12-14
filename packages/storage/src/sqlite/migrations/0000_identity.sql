CREATE TABLE `platform_state` (
	`singleton` integer PRIMARY KEY NOT NULL,
	`instance_id` text NOT NULL,
	`first_admin_id` text NOT NULL,
	`initialized_at` integer NOT NULL,
	`security_epoch` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`first_admin_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "singleton" CHECK("platform_state"."singleton" = 1)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_state_instance_id_unique` ON `platform_state` (`instance_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`login_name` text NOT NULL,
	`display_name` text NOT NULL,
	`credential_ref` text NOT NULL,
	`status` text NOT NULL,
	`auth_version` integer DEFAULT 1 NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "user_status" CHECK("users"."status" in ('active', 'disabled'))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `users_login_name_unique` ON `users` (`login_name`);
