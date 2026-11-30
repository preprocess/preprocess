CREATE TABLE "run_log_coverage" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"since" timestamp with time zone,
	"failed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "run_log_index" (
	"organization_id" text NOT NULL,
	"id" text NOT NULL,
	"at" timestamp (3) with time zone NOT NULL,
	"agent_id" text NOT NULL,
	"deployment_id" text,
	"case_id" text,
	"source" text NOT NULL,
	"level" text NOT NULL,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"duration_ms" double precision,
	"trace_id" text,
	"span_id" text,
	"error" jsonb,
	"data" text,
	"data_truncated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "run_log_index_organization_id_id_pk" PRIMARY KEY("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "run_log_coverage" ADD CONSTRAINT "run_log_coverage_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_log_index" ADD CONSTRAINT "run_log_index_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "run_log_index_organization_id_agent_id_id_index" ON "run_log_index" USING btree ("organization_id","agent_id","id");--> statement-breakpoint
CREATE INDEX "run_log_index_organization_id_case_id_id_index" ON "run_log_index" USING btree ("organization_id","case_id","id");--> statement-breakpoint
CREATE INDEX "run_log_index_at_index" ON "run_log_index" USING btree ("at");
--> statement-breakpoint
-- Tenant security for the run log index and its coverage (see 0001_security.sql).
GRANT SELECT, INSERT, UPDATE, DELETE ON run_log_index, run_log_coverage TO preprocess_app, preprocess_system;--> statement-breakpoint
ALTER TABLE run_log_index ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE run_log_index FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON run_log_index USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));--> statement-breakpoint
ALTER TABLE run_log_coverage ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE run_log_coverage FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON run_log_coverage USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));
