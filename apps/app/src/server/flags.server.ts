import { getCookie, setResponseHeader } from "@tanstack/react-start/server";
import { env } from "cloudflare:workers";

import { activeOrganizationId } from "./api.server";
import { FLAGS_COOKIE, flagOn } from "./flags";

/**
 * Whether the page folds (PRE-196) are on for this request's organization.
 * They are on for every organization; a listed test organization can turn
 * them off with the pp_flags cookie.
 * The response says which, in `x-page-folds`, so a measurement can tell
 * which path served each document.
 */
export async function pageFoldsOn() {
  const on = flagOn(
    env,
    await activeOrganizationId(),
    "page-folds",
    getCookie(FLAGS_COOKIE),
  );
  setResponseHeader("x-page-folds", on ? "on" : "off");
  return on;
}

/**
 * Whether parallel seeds (PRE-196) are on for this request's organization.
 * Off unless the organization is listed for it; a listed one can turn it off
 * with the pp_flags cookie. The response says which, in `x-seed-parallel`.
 */
export async function seedParallelOn() {
  const on = flagOn(
    env,
    await activeOrganizationId(),
    "seed-parallel",
    getCookie(FLAGS_COOKIE),
  );
  setResponseHeader("x-seed-parallel", on ? "on" : "off");
  return on;
}

/**
 * Whether seed trim (PRE-196) is on for this request's organization. Off
 * unless the organization is listed for it; a listed one can turn it off
 * with the pp_flags cookie. The response says which, in `x-seed-trim`.
 */
export async function seedTrimOn() {
  const on = flagOn(
    env,
    await activeOrganizationId(),
    "seed-trim",
    getCookie(FLAGS_COOKIE),
  );
  setResponseHeader("x-seed-trim", on ? "on" : "off");
  return on;
}
