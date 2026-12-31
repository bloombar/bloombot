CREATE TABLE `course_discord_removals` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`course_id` text NOT NULL,
	`server_id` text NOT NULL,
	`category_name` text NOT NULL,
	`channel_name` text,
	`removed_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `course_discord_removals_course_id_idx` ON `course_discord_removals` (`course_id`);--> statement-breakpoint
CREATE INDEX `course_discord_removals_organization_id_idx` ON `course_discord_removals` (`organization_id`);