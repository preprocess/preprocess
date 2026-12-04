CREATE TABLE cases (
  case_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  assignees TEXT NOT NULL,
  pending_approvals INTEGER NOT NULL,
  messages INTEGER NOT NULL,
  last_message TEXT,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL
);
CREATE INDEX cases_org_updated ON cases (org_id, updated_at DESC, case_id DESC);
CREATE INDEX cases_org_agent_updated ON cases (org_id, agent_id, updated_at DESC, case_id DESC);
CREATE INDEX cases_org_status_agent ON cases (org_id, status, agent_id);
CREATE INDEX cases_org_pending ON cases (org_id, updated_at DESC, case_id DESC) WHERE pending_approvals > 0;
