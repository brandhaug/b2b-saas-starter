ALTER TABLE `notifications` ADD `email_eligible` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `notifications` ADD `account_level` integer DEFAULT false NOT NULL;--> statement-breakpoint
DROP INDEX `account_issuer_accountId_uidx`;--> statement-breakpoint
CREATE UNIQUE INDEX `account_providerId_accountId_uidx` ON `account` (`providerId`,`accountId`);--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_invitations_pending_email_uidx` ON `workspace_invitations` (`workspaceId`,lower(trim(email))) WHERE status = 'pending';--> statement-breakpoint
ALTER TABLE `webhook_investigation_tasks` DROP COLUMN `transition_id`;