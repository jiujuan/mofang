CREATE TABLE `leases` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`epoch` integer NOT NULL,
	`claimed_at` integer NOT NULL,
	`heartbeat_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`released_at` integer,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "lease_worker" CHECK(length(trim("leases"."worker_id")) between 1 and 512),
	CONSTRAINT "lease_epoch" CHECK("leases"."epoch" > 0),
	CONSTRAINT "lease_times" CHECK("leases"."heartbeat_at" >= "leases"."claimed_at" and "leases"."expires_at" > "leases"."claimed_at"),
	CONSTRAINT "lease_release" CHECK("leases"."released_at" is null or "leases"."released_at" >= "leases"."claimed_at")
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `one_live_lease` ON `leases` (`execution_id`) WHERE "leases"."released_at" is null;--> statement-breakpoint
CREATE INDEX `stale_leases` ON `leases` (`expires_at`) WHERE "leases"."released_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `leases_execution_id_epoch_unique` ON `leases` (`execution_id`,`epoch`);--> statement-breakpoint
CREATE UNIQUE INDEX `leases_id_execution_id_unique` ON `leases` (`id`,`execution_id`);--> statement-breakpoint
CREATE TABLE `slot_holds` (
	`lease_id` text NOT NULL,
	`scope_kind` text NOT NULL,
	`scope_id` text NOT NULL,
	`slot_no` integer NOT NULL,
	`released_at` integer,
	PRIMARY KEY(`lease_id`, `scope_kind`),
	FOREIGN KEY (`lease_id`) REFERENCES `leases`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "slot_scope_kind" CHECK("slot_holds"."scope_kind" in ('system','workspace','engine')),
	CONSTRAINT "slot_scope_id" CHECK(length(trim("slot_holds"."scope_id")) between 1 and 512),
	CONSTRAINT "slot_no" CHECK("slot_holds"."slot_no" >= 1)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `occupied_slot` ON `slot_holds` (`scope_kind`,`scope_id`,`slot_no`) WHERE "slot_holds"."released_at" is null;--> statement-breakpoint
DROP INDEX `one_occupied_execution_slot`;