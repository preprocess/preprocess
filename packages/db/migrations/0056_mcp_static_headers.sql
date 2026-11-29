ALTER TYPE "public"."mcp_auth" ADD VALUE 'headers';--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "header_names" text[];