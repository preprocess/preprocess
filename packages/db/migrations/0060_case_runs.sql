CREATE TABLE "case_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"case_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"deployment_id" text NOT NULL,
	"number" integer NOT NULL,
	"trace_id" text NOT NULL,
	"status" "case_status" NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"case_cost_before" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "case_runs_case_number_unique" UNIQUE("case_id","number")
);
--> statement-breakpoint
ALTER TABLE "case_runs" ADD CONSTRAINT "case_runs_organization_id_case_id_cases_organization_id_id_fk" FOREIGN KEY ("organization_id","case_id") REFERENCES "public"."cases"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "case_runs_organization_id_started_at_index" ON "case_runs" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE INDEX "case_runs_organization_id_agent_id_started_at_index" ON "case_runs" USING btree ("organization_id","agent_id","started_at");--> statement-breakpoint
-- Cases started before runs had their own rows: their latest run, as run 1
-- with the case's status, times and cost so far. The trace id is the first
-- 16 bytes of SHA-256 of the case id, as the OpenTelemetry export makes it.
INSERT INTO case_runs (id, organization_id, case_id, agent_id, deployment_id, number, trace_id, status, started_at, ended_at, cost_micro_usd)
SELECT 'run_' || replace(gen_random_uuid()::text, '-', ''), c.organization_id, c.id, c.agent_id, c.deployment_id, 1,
  encode(substring(sha256(convert_to(c.id, 'UTF8')) from 1 for 16), 'hex'),
  c.status, c.created_at,
  CASE
    WHEN c.status IN ('completed', 'failed') THEN coalesce(c.completed_at, c.updated_at)
    WHEN c.status IN ('waiting', 'halted', 'cancelled') THEN c.updated_at
  END,
  c.cost_micro_usd
FROM cases c
WHERE c.status <> 'queued'
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Tenant security for case runs (see 0001_security.sql).
GRANT SELECT, INSERT, UPDATE, DELETE ON case_runs TO preprocess_app, preprocess_system;--> statement-breakpoint
ALTER TABLE case_runs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE case_runs FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON case_runs USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));
