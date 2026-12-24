PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_course_approval_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`course_id` text NOT NULL,
	`action` text NOT NULL,
	`account_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "course_approval_events_action_check" CHECK("__new_course_approval_events"."action" in ('auto-approve', 'approve', 'revoke', 'deny'))
);
--> statement-breakpoint
INSERT INTO `__new_course_approval_events`("id", "organization_id", "course_id", "action", "account_id", "created_at") SELECT "id", "organization_id", "course_id", "action", "account_id", "created_at" FROM `course_approval_events`;--> statement-breakpoint
DROP TABLE `course_approval_events`;--> statement-breakpoint
ALTER TABLE `__new_course_approval_events` RENAME TO `course_approval_events`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `course_approval_events_course_id_idx` ON `course_approval_events` (`course_id`);--> statement-breakpoint
CREATE INDEX `course_approval_events_organization_id_idx` ON `course_approval_events` (`organization_id`);--> statement-breakpoint
ALTER TABLE `courses` ADD `ai_approval_denied_at` integer;