import * as Prove from "@alchemy.run/domain/Prove";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Case } from "../src/Case/Case.aggregate.ts";

// What Verify says of a case's three rules: each is checked on every sequence of up to three
// commands, and proved for every command with the case's answers, approvals and the actor's
// agents tried with up to two items each (the prover's bound for collections).
it.effect("a case keeps its rules", () =>
  Effect.gen(function* () {
    const report = yield* Verify.aggregate(Case, {});
    console.log(Verify.render(report));
    expect(Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]))).toEqual({
      AnAgentNeverChangesAPersonsAnswer: "checked",
      OnlyAnEditorDecidesAnApproval: "checked",
      AClosedCaseStaysClosed: "checked",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("the prover reads every command, but proves the rules only for short collections", () =>
  Prove.invariants(Case, { source: new URL("../src/Case/Case.aggregate.ts", import.meta.url) }).pipe(
    Effect.flip,
    Effect.map((error) => {
      expect(error._tag).toBe("InvariantsNotProved");
      const report = (error as unknown as { report: { agreement: { compared: number; differs: Array<unknown> }; unread: Array<unknown> } }).report;
      expect(report.unread).toEqual([]);
      expect(report.agreement.differs).toEqual([]);
      console.log("paths compared with the real code:", report.agreement.compared);
    }),
    Effect.provide(NodeServices.layer),
  ),
);
