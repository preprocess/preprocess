-- Live sync of agents and the inbox (design doc 11, stage C2). Expand only:
-- new functions and triggers; nothing the previous code reads changes.
--
-- Same rules as sync_record_case (0058): deferred to commit, so each stamp
-- takes the organization's sync_heads row lock there and versions stay
-- gap-free and in commit order; an organization deleted in the same
-- transaction records nothing.
CREATE FUNCTION sync_stamp(org text, kind text, row_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organization o WHERE o.id = org) THEN
    RETURN;
  END IF;
  INSERT INTO sync_heads AS h (organization_id, version) VALUES (org, 1)
    ON CONFLICT (organization_id) DO UPDATE SET version = h.version + 1
    RETURNING h.version INTO v;
  INSERT INTO sync_changes (organization_id, entity, entity_id, version)
    VALUES (org, kind, row_id, v)
    ON CONFLICT (organization_id, entity, entity_id) DO UPDATE SET version = excluded.version;
END
$$;--> statement-breakpoint

-- An agent row: the agent and its production deployment, the
-- production-environment deployment promoted most recently.
CREATE FUNCTION sync_record_agent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_TABLE_NAME = 'agents' THEN
    PERFORM sync_stamp(r.organization_id, 'agent', r.id);
  ELSIF r.environment = 'production' THEN
    PERFORM sync_stamp(r.organization_id, 'agent', r.agent_id);
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_agents AFTER INSERT OR UPDATE OR DELETE ON agents
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_agent();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_agent_deployments AFTER INSERT OR UPDATE OR DELETE ON deployments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_agent();--> statement-breakpoint

-- The inbox is per person and derived (apps/api/src/inbox.ts), so these
-- stamps don't name a row: they tell the sync object whose inbox to work out
-- again. "read:<userId>" is that person's alone; "case:<caseId>" and
-- "guardrails" may change anyone's.
CREATE FUNCTION sync_record_inbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  id text;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_TABLE_NAME = 'cases' THEN
    id := 'case:' || r.id;
  ELSIF TG_TABLE_NAME = 'inbox_reads' THEN
    id := 'read:' || r.user_id;
  ELSIF TG_TABLE_NAME = 'guardrail_requests' THEN
    id := 'guardrails';
  ELSE
    id := 'case:' || r.case_id;
  END IF;
  PERFORM sync_stamp(r.organization_id, 'inbox', id);
  RETURN NULL;
END
$$;--> statement-breakpoint
-- Cases change often (cost, timestamps); only what decides which items exist
-- counts. A title change is a case change the sync object sees itself.
CREATE CONSTRAINT TRIGGER sync_inbox_cases_insert AFTER INSERT ON cases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status = 'waiting' OR NEW.review_since IS NOT NULL)
  EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_cases_update AFTER UPDATE ON cases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (
    OLD.status IS DISTINCT FROM NEW.status
    OR OLD.waiting_on_group_id IS DISTINCT FROM NEW.waiting_on_group_id
    OR OLD.waiting_since IS DISTINCT FROM NEW.waiting_since
    OR OLD.review_since IS DISTINCT FROM NEW.review_since
    OR OLD.review_fields IS DISTINCT FROM NEW.review_fields
  )
  EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_cases_delete AFTER DELETE ON cases
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_case_assignees AFTER INSERT OR UPDATE OR DELETE ON case_assignees
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_case_mentions AFTER INSERT OR UPDATE OR DELETE ON case_mentions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_case_approvals AFTER INSERT OR UPDATE OR DELETE ON case_approvals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_agent_memories AFTER INSERT OR UPDATE OR DELETE ON agent_memories
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_guardrail_requests AFTER INSERT OR UPDATE OR DELETE ON guardrail_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_inbox_reads AFTER INSERT OR UPDATE OR DELETE ON inbox_reads
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_record_inbox();
