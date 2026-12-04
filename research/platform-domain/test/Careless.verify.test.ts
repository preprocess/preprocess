import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Case } from "./fixtures/CarelessCase.aggregate.ts";

// The same case with two bugs: ProposeAnswer forgets the lock, and DecideApproval lets a viewer decide.
it.effect("Verify finds both bugs, with the commands that show each", () =>
  Effect.gen(function* () {
    const report = yield* Verify.aggregate(Case, {}).pipe(Effect.flip);
    const text = String((report as { message?: string }).message ?? report);
    console.log(text.slice(0, 5000));
    expect(text).toContain("AnAgentNeverChangesAPersonsAnswer");
    expect(text).toContain("OnlyAnEditorDecidesAnApproval");
  }).pipe(Effect.provide(NodeServices.layer)),
);
