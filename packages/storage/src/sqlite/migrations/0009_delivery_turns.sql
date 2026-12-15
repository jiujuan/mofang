PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_delivery_items` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`item_key` text NOT NULL,
	`required` integer NOT NULL,
	`min_count` integer NOT NULL,
	`max_count` integer NOT NULL,
	`rule_json` text NOT NULL,
	`status` text NOT NULL DEFAULT 'pending',
	`reason_code` text,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "delivery_item_status" CHECK("__new_delivery_items"."status" in ('pending','checking','missing','invalid','transferring',
    'transfer_failed','verified')),
	CONSTRAINT "delivery_item_rule" CHECK("__new_delivery_items"."required" in (0,1) and "__new_delivery_items"."min_count" >= "__new_delivery_items"."required"
    and "__new_delivery_items"."max_count" >= max(1,"__new_delivery_items"."min_count") and "__new_delivery_items"."revision" > 0 and json_valid("__new_delivery_items"."rule_json"))
) STRICT;--> statement-breakpoint
INSERT INTO `__new_delivery_items`("id", "task_id", "execution_id", "item_key", "required", "min_count", "max_count", "rule_json", "status", "reason_code", "revision")
SELECT d."id", d."task_id",
  COALESCE(
    (SELECT da."execution_id" FROM `delivery_attempts` da WHERE da."item_id" = d."id" ORDER BY da."created_at", da."id" LIMIT 1),
    (SELECT e."id" FROM `executions` e WHERE e."task_id" = d."task_id" ORDER BY e."created_at", e."id" LIMIT 1)
  ),
  d."item_key", d."required", d."min_count", d."max_count", d."rule_json", d."status", d."reason_code", d."revision"
FROM `delivery_items` d
WHERE COALESCE(
  (SELECT da."execution_id" FROM `delivery_attempts` da WHERE da."item_id" = d."id" ORDER BY da."created_at", da."id" LIMIT 1),
  (SELECT e."id" FROM `executions` e WHERE e."task_id" = d."task_id" ORDER BY e."created_at", e."id" LIMIT 1)
) IS NOT NULL;--> statement-breakpoint
DROP TABLE `delivery_items`;--> statement-breakpoint
ALTER TABLE `__new_delivery_items` RENAME TO `delivery_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_items_id_task_id_unique` ON `delivery_items` (`id`,`task_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_items_id_execution_id_unique` ON `delivery_items` (`id`,`execution_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `delivery_items_execution_id_item_key_unique` ON `delivery_items` (`execution_id`,`item_key`);--> statement-breakpoint
CREATE INDEX `delivery_items_by_execution` ON `delivery_items` (`execution_id`,`item_key`);
