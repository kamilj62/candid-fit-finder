export type CostModeEnvironment = { CFF_ZERO_COST_MODE?: string };

/**
 * Fail closed: hosted inference is zero-cost unless the server explicitly sets
 * CFF_ZERO_COST_MODE=false. Browser request fields never participate here.
 */
export function isZeroCostMode(env: CostModeEnvironment): boolean {
  return env.CFF_ZERO_COST_MODE?.trim().toLowerCase() !== "false";
}

export const ZERO_COST_AI_MESSAGE = "Optional AI suggestions are turned off in zero-cost beta mode. Continue with manual profile entry and deterministic matching.";
