ALTER TABLE `courses` ADD `pending_admins_roles` text;--> statement-breakpoint
ALTER TABLE `courses` ADD `pending_students_roles` text;--> statement-breakpoint
ALTER TABLE `courses` ADD `admins_role_used` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `students_role_used` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- SRV-17: which of the existing roles were used on Discord cannot be known, so
-- each one a course names counts as used.
UPDATE `courses` SET `admins_role_used` = true WHERE `admins_role` IS NOT NULL;--> statement-breakpoint
UPDATE `courses` SET `students_role_used` = true WHERE `students_role` IS NOT NULL;
