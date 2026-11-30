CREATE TABLE "sync_changes" (
	"organization_id" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text NOT NULL,
	"version" bigint NOT NULL,
	CONSTRAINT "sync_changes_organization_id_entity_entity_id_pk" PRIMARY KEY("organization_id","entity","entity_id")
);
--> statement-breakpoint
CREATE TABLE "sync_heads" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"access_version" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_heads" ADD CONSTRAINT "sync_heads_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_changes_organization_id_version_index" ON "sync_changes" USING btree ("organization_id","version");--> statement-breakpoint
-- Tenant security for the sync log (see 0001_security.sql).
GRANT SELECT, INSERT, UPDATE, DELETE ON sync_heads, sync_changes TO preprocess_app, preprocess_system;--> statement-breakpoint
ALTER TABLE sync_heads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE sync_heads FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON sync_heads USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));--> statement-breakpoint
ALTER TABLE sync_changes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE sync_changes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant ON sync_changes USING (organization_id = current_setting('app.org_id', true)) WITH CHECK (organization_id = current_setting('app.org_id', true));--> statement-breakpoint

-- Change versions (design doc 11). These triggers are deferred, so they run
-- as their transaction commits. Each takes the organization's sync_heads row
-- lock there and holds it until the commit ends, which orders versions by
-- commit: a reader that sees version n sees every version below it. Nothing
-- else takes that lock earlier in a transaction, so it can't deadlock. An
-- organization deleted in the same transaction records nothing.
CREATE FUNCTION sync_record_case() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  org text;
  case_id text;
  v bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    org := OLD.organization_id;
    IF TG_TABLE_NAME = 'cases' THEN case_id := OLD.id; ELSE case_id := OLD.case_id; END IF;
  ELSE
    org := NEW.organization_id;
    IF TG_TABLE_NAME = 'cases' THEN case_id := NEW.id; ELSE case_id := NEW.case_id; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM organization o WHERE o.id = org) THEN
    RETURN NULL;
  END IF;
  INSERT INTO sync_heads AS h (organization_id, version) VALUES (org, 1)
    ON CONFLICT (organization_id) DO UPDATE SET version = h.version + 1
    RETURNING h.version INTO v;
  INSERT INTO sync_changes (organization_id, entity, entity_id, version)
    VALUES (org, 'case', case_id, v)
    ON CONFLICT (organization_id, entity, entity_id) DO UPDATE SET version = excluded.version;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_cases AFTER INSERT OR UPDATE OR DELETE ON cases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_case();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_case_assignees AFTER INSERT OR UPDATE OR DELETE ON case_assignees
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_case();--> statement-breakpoint

-- Who may see which agent's rows (apps/api/src/access.ts) reads roles,
-- groups, group members and grants. A change to any of them moves the
-- organization's access version, and the sync Durable Object recomputes its
-- connections' visibility when it sees the new value.
CREATE FUNCTION sync_record_access() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  org text;
BEGIN
  IF TG_OP = 'DELETE' THEN org := OLD.organization_id; ELSE org := NEW.organization_id; END IF;
  IF NOT EXISTS (SELECT 1 FROM organization o WHERE o.id = org) THEN
    RETURN NULL;
  END IF;
  INSERT INTO sync_heads AS h (organization_id, access_version) VALUES (org, 1)
    ON CONFLICT (organization_id) DO UPDATE SET access_version = h.access_version + 1;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_member AFTER INSERT OR UPDATE OR DELETE ON member
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_access();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_groups AFTER INSERT OR UPDATE OR DELETE ON groups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_access();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_group_members AFTER INSERT OR UPDATE OR DELETE ON group_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_access();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_agent_grants AFTER INSERT OR UPDATE OR DELETE ON agent_grants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_access();
