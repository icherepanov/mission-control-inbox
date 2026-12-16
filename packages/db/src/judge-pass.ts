import type { CanonicalItem, JudgeSignals } from "@mission-control/core";
import { compareJudge, judgeSaysNothingPending, judgeSkipsDigest } from "@mission-control/core";
import type { JudgeMode } from "@mission-control/config";
import type { Db } from "./client";
import { loadJudgeSignals, pruneJudgeSignals, saveJudgeSignals } from "./judge";
import { audit, listOpenItems } from "./repo";

/* ============================================================
 * The judge pass (System One).
 *
 * Runs BEFORE enrichment on every sweep and answers five
 * calibrated questions about each open item that has not been
 * judged at its current content. The answers do three things once
 * the mode is "on": they set the band for cards no LLM has read,
 * they let the automated mail pile be decided in one pass instead
 * of twelve items at a time, and they say which items are not
 * worth an LLM brief at all.
 *
 * In shadow mode the answers are stored and compared against the
 * briefs that already exist, and nothing else happens — which is
 * the only honest way to pick thresholds for a specific inbox.
 * ============================================================ */

/** Injected so this file keeps its single dependency direction: the
 * decision client and its questions live in @mission-control/enrichment,
 * exactly as the Enricher does. */
export interface JudgeRunner {
  run(items: CanonicalItem[]): Promise<{
    signals: Map<string, JudgeSignals>;
    calls: number;
    ms: number;
    cost?: number;
    error?: string;
  }>;
}

/** Items per pass. Ten requests at ~300ms each, well inside a sweep, and
 * the freshest are always first — a backlog drains over a few sweeps
 * instead of blocking one. */
const JUDGE_ITEM_CAP = 60;
/** How deep the open list is read before the cap applies. */
const JUDGE_SCAN = 250;

export interface JudgeResult {
  judged: number;
  calls: number;
  /** open items still carrying no current answers */
  pending: number;
  cost?: number;
  /** shadow/on: how the answers compare with the briefs that exist */
  agree?: Record<string, number>;
  /** how many briefs this pass would save, and how much mail it would clear */
  wouldSkipDigest?: number;
  wouldClear?: number;
  error?: string;
}

export async function judgePending(
  db: Db,
  userId: string,
  runner: JudgeRunner,
  opts: { mode: JudgeMode; cap?: number } = { mode: "shadow" },
): Promise<JudgeResult> {
  if (opts.mode === "off") return { judged: 0, calls: 0, pending: 0 };
  const open = await listOpenItems(db, userId, JUDGE_SCAN);
  if (!open.length) return { judged: 0, calls: 0, pending: 0 };

  const stored = await loadJudgeSignals(db, userId);
  /* Answers for items that are gone are dead weight — this is what keeps the
   * settings table from growing with the inbox. Only when the whole open set
   * fits in one scan, though: past that, "not in this window" is not "gone",
   * and pruning on it would re-buy the same answers every sweep. */
  if (open.length < JUDGE_SCAN) {
    await pruneJudgeSignals(db, userId, new Set(open.map((o) => o.item.id)), stored).catch(
      () => 0,
    );
  }

  const todo = open
    .filter(({ item }) => stored.get(item.id)?.hash !== item.contentHash)
    .map(({ item }) => item);
  if (!todo.length) return { judged: 0, calls: 0, pending: 0 };

  const cap = opts.cap ?? JUDGE_ITEM_CAP;
  const batch = todo.slice(0, cap);
  const res = await runner.run(batch);
  if (res.signals.size) {
    await saveJudgeSignals(db, userId, res.signals);
  }

  /* What this pass would have changed. Written even when the mode is "on",
   * because it is also the running record of how much of the work the judge
   * is actually taking over. */
  const agree: Record<string, number> = {};
  let wouldSkipDigest = 0;
  let wouldClear = 0;
  for (const { item, digest, digestCurrent } of open) {
    const signals = res.signals.get(item.id);
    if (!signals) continue;
    const verdict = compareJudge(signals, digestCurrent ? digest : null);
    agree[verdict] = (agree[verdict] ?? 0) + 1;
    if (!digestCurrent && judgeSkipsDigest(signals)) wouldSkipDigest++;
    if (item.source === "gmail" && judgeSaysNothingPending(signals)) wouldClear++;
  }

  await audit(db, userId, "judge.pass", {
    mode: opts.mode,
    judged: res.signals.size,
    asked: batch.length,
    calls: res.calls,
    ms: res.ms,
    ...(res.cost !== undefined ? { cost: res.cost } : {}),
    agree,
    wouldSkipDigest,
    wouldClear,
    ...(res.error ? { error: res.error } : {}),
  }).catch(() => {});

  return {
    judged: res.signals.size,
    calls: res.calls,
    pending: todo.length - res.signals.size,
    ...(res.cost !== undefined ? { cost: res.cost } : {}),
    agree,
    wouldSkipDigest,
    wouldClear,
    ...(res.error ? { error: res.error } : {}),
  };
}
