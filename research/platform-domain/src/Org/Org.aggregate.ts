import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Actor, CurrentActor, Role, Session } from "../Actor.ts";
import { OrgId, UserId } from "../ids.ts";
import { Forbidden, NoSuchOrg, OrgExists } from "../Rejections.ts";

export class OrgCreated extends Domain.Event("OrgCreated", { name: Schema.String, ownerId: UserId }) {}
export class MemberRoleSet extends Domain.Event("MemberRoleSet", { userId: UserId, role: Role }) {}
export class MemberRemoved extends Domain.Event("MemberRemoved", { userId: UserId }) {}
export class LastOwner extends Domain.Rejection("LastOwner", {}, { httpApiStatus: 409 }) {}

export class CreateOrg extends Domain.Command("CreateOrg", {
  middleware: [Session],
  input: { orgId: OrgId, name: Schema.String, ownerId: UserId },
  events: [OrgCreated],
  rejects: [OrgExists, Forbidden],
}) {}
export class SetMemberRole extends Domain.Command("SetMemberRole", {
  middleware: [Session],
  input: { orgId: OrgId, userId: UserId, role: Role },
  events: [MemberRoleSet],
  rejects: [NoSuchOrg, Forbidden, LastOwner],
}) {}
export class RemoveMember extends Domain.Command("RemoveMember", {
  middleware: [Session],
  input: { orgId: OrgId, userId: UserId },
  events: [MemberRemoved],
  rejects: [NoSuchOrg, Forbidden, LastOwner],
}) {}

const Active = Schema.TaggedStruct("Active", { name: Schema.String, members: Schema.Record(Schema.String, Role) });
const OrgState = Schema.Union([Schema.TaggedStruct("None", {}), Active]);
type OrgState = typeof OrgState.Type;

const owners = (members: Readonly<Record<string, string>>) =>
  Object.keys(members).filter((id) => members[id] === "owner").length;
const admin = (actor: Actor, orgId: string) =>
  actor._tag === "System" || (actor._tag === "Person" && actor.orgId === orgId && (actor.role === "owner" || actor.role === "admin"));

/** An org and who is in it with which role. Group membership lives in Better Auth. */
export class Org extends Domain.Aggregate("Org", {
  id: OrgId,
  state: OrgState,
  initial: { _tag: "None" },
  invariants: {
    AnOrgAlwaysHasAnOwner: (org) => org._tag !== "Active" || owners(org.members) >= 1,
  },
  commands: [CreateOrg, SetMemberRole, RemoveMember],
  keyOf: (command) => command.orgId,
  decide: {
    CreateOrg: Effect.fn(function* (s, cmd) {
      if (s._tag !== "None") return yield* new OrgExists();
      if ((yield* CurrentActor)._tag !== "System") return yield* new Forbidden({ reason: "platform only" });
      return [new OrgCreated({ name: cmd.name, ownerId: cmd.ownerId })];
    }),
    SetMemberRole: Effect.fn(function* (s, cmd) {
      if (s._tag !== "Active") return yield* new NoSuchOrg();
      if (!admin(yield* CurrentActor, cmd.orgId)) return yield* new Forbidden({ reason: "role" });
      if (s.members[cmd.userId] === "owner" && cmd.role !== "owner" && owners(s.members) === 1)
        return yield* new LastOwner();
      return [new MemberRoleSet({ userId: cmd.userId, role: cmd.role })];
    }),
    RemoveMember: Effect.fn(function* (s, cmd) {
      if (s._tag !== "Active") return yield* new NoSuchOrg();
      if (!admin(yield* CurrentActor, cmd.orgId)) return yield* new Forbidden({ reason: "role" });
      if (s.members[cmd.userId] === undefined) return [];
      if (s.members[cmd.userId] === "owner" && owners(s.members) === 1) return yield* new LastOwner();
      return [new MemberRemoved({ userId: cmd.userId })];
    }),
  },
  evolve: {
    OrgCreated: (_, e) => ({ _tag: "Active" as const, name: e.name, members: { [e.ownerId]: "owner" as const } }),
    MemberRoleSet: (s, e) => (s._tag === "Active" ? { ...s, members: { ...s.members, [e.userId]: e.role } } : s),
    MemberRemoved: (s, e) => {
      if (s._tag !== "Active") return s;
      const { [e.userId]: _, ...members } = s.members;
      return { ...s, members };
    },
  },
}) {}
