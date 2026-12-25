ALTER TABLE `courses` ADD `pending_admins_roles` text;--> statement-breakpoint
ALTER TABLE `courses` ADD `pending_students_roles` text;--> statement-breakpoint
ALTER TABLE `courses` ADD `admins_role_transfer_begun` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `courses` ADD `students_role_transfer_begun` integer DEFAULT false NOT NULL;