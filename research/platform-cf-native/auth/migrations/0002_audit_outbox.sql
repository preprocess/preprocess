-- Audit outbox written by SQLite triggers, so each audited row change and
-- its outbox row commit in the same statement (SQLite runs a trigger inside
-- the statement that fired it). A drainer moves rows to the organization's
-- Durable Object hash chain and marks them delivered.
create table audit_outbox (
  seq integer primary key autoincrement,
  organization_id text not null,
  action text not null,
  target_type text not null,
  target_id text not null,
  actor_id text,
  payload text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  delivered_at text
);
create index audit_outbox_pending on audit_outbox (delivered_at, seq);

create trigger organization_audit_insert after insert on "organization" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.id, 'organization.created', 'organization', new.id, new.createdBy,
    json_object('name', new.name, 'slug', new.slug));
end;

create trigger member_audit_insert after insert on "member" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.organizationId, 'member.added', 'member', new.id, null,
    json_object('userId', new.userId, 'role', new.role));
end;

create trigger member_audit_role after update of role on "member" when old.role is not new.role begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.organizationId, 'member.role_changed', 'member', new.id, null,
    json_object('userId', new.userId, 'from', old.role, 'to', new.role));
end;

create trigger member_audit_delete after delete on "member" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (old.organizationId, 'member.removed', 'member', old.id, null,
    json_object('userId', old.userId, 'role', old.role));
end;

create trigger invitation_audit_insert after insert on "invitation" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.organizationId, 'invitation.created', 'invitation', new.id, new.inviterId,
    json_object('email', new.email, 'role', new.role));
end;

create trigger invitation_audit_status after update of status on "invitation" when old.status is not new.status begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.organizationId, 'invitation.' || new.status, 'invitation', new.id, null,
    json_object('email', new.email));
end;

create trigger apikey_audit_insert after insert on "apikey" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (new.referenceId, 'api_key.created', 'api_key', new.id, null,
    json_object('name', new.name, 'start', new.start));
end;

create trigger apikey_audit_delete after delete on "apikey" begin
  insert into audit_outbox (organization_id, action, target_type, target_id, actor_id, payload)
  values (old.referenceId, 'api_key.deleted', 'api_key', old.id, null,
    json_object('name', old.name));
end;

-- Fault injection for the spike only: a row here makes the outbox insert for
-- that target_type abort, which must abort the audited statement with it.
create table spike_fail (target_type text primary key);
create trigger audit_outbox_fault before insert on audit_outbox
when exists (select 1 from spike_fail where target_type = new.target_type) begin
  select raise(abort, 'spike: injected outbox failure');
end;
