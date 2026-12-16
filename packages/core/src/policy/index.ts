import type { CanonicalItem, Policy, RuleSet, Scored } from "../contracts";
import { muteKey, scoreItem } from "./score";

export * from "./score";
export * from "./prefs";

/** The default Policy: the deterministic scorer. */
export const defaultPolicy: Policy = {
  score(item: CanonicalItem, rules: RuleSet): Scored {
    return scoreItem(item, rules);
  },
};

export { muteKey };
export * from "./invites";
export * from "./judge";
export * from "./propose";
