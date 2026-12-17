PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_users` (
	`id` text PRIMARY KEY NOT NULL,
	`login_name` text NOT NULL,
	`display_name` text NOT NULL,
	`credential_ref` text NOT NULL,
	`status` text NOT NULL,
	`auth_version` integer DEFAULT 1 NOT NULL,
	`active_role` text DEFAULT 'Member' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "user_status" CHECK("__new_users"."status" in ('active', 'disabled')),
	CONSTRAINT "user_active_role" CHECK("__new_users"."active_role" in ('Admin', 'Builder', 'Member', 'Approver'))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_users`("id", "login_name", "display_name", "credential_ref", "status", "auth_version", "active_role", "revision", "created_at") SELECT "id", "login_name", "display_name", "credential_ref", "status", "auth_version", 'Member', "revision", "created_at" FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint
CREATE UNIQUE INDEX `users_login_name_unique` ON `users` (`login_name`);--> statement-breakpoint
CREATE TABLE `__new_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text NOT NULL,
	`role` text DEFAULT 'Member' NOT NULL,
	`operation` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`resource_id` text NOT NULL,
	`receipt_json` text NOT NULL,
	`accepted_at` integer NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "request_receipt" CHECK(json_valid("__new_requests"."receipt_json")),
	CONSTRAINT "request_role" CHECK("__new_requests"."role" in ('Admin', 'Builder', 'Member', 'Approver'))
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_requests`("id", "actor_id", "role", "operation", "idempotency_key", "request_hash", "resource_id", "receipt_json", "accepted_at") SELECT "id", "actor_id", 'Member', "operation", "idempotency_key", "request_hash", "resource_id", "receipt_json", "accepted_at" FROM `requests`;--> statement-breakpoint
DROP TABLE `requests`;--> statement-breakpoint
ALTER TABLE `__new_requests` RENAME TO `requests`;--> statement-breakpoint
CREATE UNIQUE INDEX `requests_actor_id_operation_idempotency_key_unique` ON `requests` (`actor_id`,`operation`,`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `requests_id_actor_id_unique` ON `requests` (`id`,`actor_id`);--> statement-breakpoint
INSERT OR IGNORE INTO `user_roles` (`user_id`, `role`, `assigned_by`, `assigned_at`) SELECT `id`, 'Admin', `id`, `created_at` FROM `users`;--> statement-breakpoint
INSERT OR IGNORE INTO `user_roles` (`user_id`, `role`, `assigned_by`, `assigned_at`) SELECT `id`, 'Builder', `id`, `created_at` FROM `users`;--> statement-breakpoint
INSERT OR IGNORE INTO `user_roles` (`user_id`, `role`, `assigned_by`, `assigned_at`) SELECT `id`, 'Member', `id`, `created_at` FROM `users`;--> statement-breakpoint
INSERT OR IGNORE INTO `user_roles` (`user_id`, `role`, `assigned_by`, `assigned_at`) SELECT `id`, 'Approver', `id`, `created_at` FROM `users`;--> statement-breakpoint
PRAGMA foreign_keys=ON;
