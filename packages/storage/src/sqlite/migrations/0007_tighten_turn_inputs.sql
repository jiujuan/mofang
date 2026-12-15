PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_turn_inputs` (
	`turn_id` text NOT NULL,
	`task_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`input_id` text NOT NULL,
	`position` integer NOT NULL,
	`name_key` text NOT NULL,
	`sha256` text NOT NULL,
	PRIMARY KEY(`turn_id`, `input_id`),
	FOREIGN KEY (`turn_id`,`task_id`) REFERENCES `turns`(`id`,`task_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`,`workspace_id`) REFERENCES `tasks`(`id`,`workspace_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`input_id`,`workspace_id`) REFERENCES `input_refs`(`id`,`workspace_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "turn_input_position" CHECK("__new_turn_inputs"."position" >= 0),
	CONSTRAINT "turn_input_name" CHECK(length(trim("__new_turn_inputs"."name_key")) between 1 and 255),
	CONSTRAINT "turn_input_digest" CHECK(length("__new_turn_inputs"."sha256") = 64
    and lower("__new_turn_inputs"."sha256") not glob '*[^0-9a-f]*')
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_turn_inputs`("turn_id", "task_id", "workspace_id", "input_id", "position", "name_key", "sha256") SELECT "turn_id", "task_id", "workspace_id", "input_id", "position", "name_key", "sha256" FROM `turn_inputs`;--> statement-breakpoint
DROP TABLE `turn_inputs`;--> statement-breakpoint
ALTER TABLE `__new_turn_inputs` RENAME TO `turn_inputs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `input_usage` ON `turn_inputs` (`input_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `turn_inputs_turn_id_position_unique` ON `turn_inputs` (`turn_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `turn_inputs_turn_id_name_key_unique` ON `turn_inputs` (`turn_id`,`name_key`);