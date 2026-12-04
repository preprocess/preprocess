import * as Domain from "@alchemy.run/domain";
import { Case } from "./Case.aggregate.ts";

/** Deletes a case: every event, its state, and everything built from them. */
export class DeleteCase extends Domain.Rewrite("DeleteCase", { of: Case, delete: true }) {}
