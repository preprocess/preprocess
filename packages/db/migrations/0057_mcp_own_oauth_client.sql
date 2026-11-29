ALTER TABLE "mcp_servers" ADD COLUMN "own_client_id" text;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "own_client_secret" "bytea";--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD COLUMN "own_client_key_version" integer;