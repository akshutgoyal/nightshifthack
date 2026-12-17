import { liveOrScripted } from "@future-agi/omega-core/testing";
import { createScriptedDispatch } from "./scripted.js";

export const SCRIPTED_MODEL_ID = "nightshift-scripted";
const MAX_MODEL_CALLS = 24;

/**
 * Keyless by default (scripted agent turns); when OMEGA_LIVE_MODEL is set in the environment
 * and keyless is false, the same agents run on that live model behind a call cap.
 */
export function createModel({ keyless = false, runDir, env = process.env } = {}) {
  const dispatch = createScriptedDispatch(runDir);
  const turns = Array.from({ length: MAX_MODEL_CALLS }, () => dispatch);
  const modelEnv = keyless ? { ...env, OMEGA_LIVE_MODEL: undefined, OMEGA_LIVE_VERTEX: undefined } : env;
  return liveOrScripted({
    scripted: { id: SCRIPTED_MODEL_ID, turns },
    maxCalls: MAX_MODEL_CALLS,
    env: modelEnv
  });
}
