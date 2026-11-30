CREATE TABLE "audit_verifications" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"ok" boolean NOT NULL,
	"checked_through_seq" bigint NOT NULL,
	"anchors_checked" integer NOT NULL,
	"break_seq" bigint,
	"break_reason" text,
	"break_day" text
);
--> statement-breakpoint
ALTER TABLE "audit_verifications" ADD CONSTRAINT "audit_verifications_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Tenant security for the last verification (see 0001_security.sql). Every
-- row belongs to one organization, which alone can read it.
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_verifications TO preprocess_app, preprocess_system;--> statement-breakpoint
ALTER TABLE audit_verifications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE audit_verifications FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON audit_verifications USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));
