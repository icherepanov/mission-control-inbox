import type { RuleSet } from "@mission-control/core";
import type { InstanceConfig } from "./instance.config";

/** Seed RuleSet v1 from instance config. */
export function seedRuleSet(cfg: InstanceConfig): RuleSet {
  return {
    version: 1,
    vips: cfg.vips,
    team: cfg.team,
    bizdevKeywords: cfg.bizdevKeywords,
    autoSenders: cfg.autoSenders,
    autoSubjects: cfg.autoSubjects,
    securityKeywords: cfg.securityKeywords,
    freshHours: cfg.freshHours,
    snoozeHour: cfg.snoozeHour,
    focusKeywords: [],
    focusChannels: [],
    deferKeywords: [],
    mutes: {},
    ladder: {},
  };
}
