import { listCorrections } from "./learning";
import type {
  CanonicalItem,
  Digest,
  Enricher,
  JudgeSignals,
  MemorySnapshot,
  RuleSet,
} from "@mission-control/core";
import {
  defaultPolicy,
  gmailClearPath,
  judgePriority,
  judgeSkipsDigest,
  DIGEST_V,
} from "@mission-control/core";
import type { Db } from "./client";
import { deleteSettings, getSettingsByPrefix, setSetting } from "./connections";
import { listPendingEnrichment, saveDigest } from "./repo";

export interface EnrichResult {
  enriched: number;
  pending: number;
  /** automated mail the judge had already decided, so no brief was bought */
  skipped?: number;
  error?: string;
}

/** How many automated emails per run get read for a triage verdict. Bounded so
 * a newsletter flood cannot crowd out real work. */
const AUTO_TRIAGE_CAP = 12;

/** Wall-clock ceiling for one user's enrichment run. 10 batches x a 45s
 * per-call deadline exceeds any serverless maxDuration, so the batch loop
 * needs its own budget — the per-call signal alone cannot bound it.
 * Deliberately BELOW both callers' ceilings (the cron's 90s per-user deadline
 * and /api/sync's 120s maxDuration), or the check could never fire and the
 * outer deadline would kill the run with nothing recorded. */
const ENRICH_BUDGET_MS = 60_000;

/** How many times the model may leave an item out before we stop offering it
 * (per exact contentHash — an edit resets it). */
const MAX_ENRICH_ATTEMPTS = 3;

interface EnrichAttempts {
  hash: string;
  tries: number;
}

const enrichAttemptsKey = (userId: string, itemId: string) =>
  `enrich.attempts:${userId.toLowerCase()}:${itemId}`;

/** The brief pass: batches of up to `batchSize`, highest band first. */
export async function enrichPending(
  db: Db,
  userId: string,
  enricher: Enricher,
  rules: RuleSet,
  memory: MemorySnapshot = { facts: [] },
  batchSize = 6,
  maxBatches = 10,
  budgetMs = ENRICH_BUDGET_MS,
  /** the judge's answers (already gated by mode — empty unless it is on) and
   * whether the Gmail clearing pass is switched on for this person, which is
   * what makes declining to buy a brief safe */
  opts: { judge?: Map<string, JudgeSignals>; autoClearGmail?: boolean } = {},
): Promise<EnrichResult> {
  const pending = await listPendingEnrichment(db, userId, batchSize * maxBatches);
  if (!pending.length) return { enriched: 0, pending: 0 };
  // what the owner said the assistant got wrong: every brief in this pass applies it
  if (!memory.corrections) memory = { ...memory, corrections: await listCorrections(db, userId).catch(() => []) };

  const bandOrder = { P0: 0, P1: 1, P2: 2, AUTO: 3 } as const;
  const all = pending.map((item) => ({ item, scored: defaultPolicy.score(item, rules) }));
  /** the judge's answers for THIS version of an item, or null */
  const signalsFor = (item: CanonicalItem): JudgeSignals | null => {
    const s = opts.judge?.get(item.id);
    return s && s.hash === item.contentHash ? s : null;
  };
  const work = all
    .filter(({ scored }) => scored.band !== "AUTO")
    .sort(
      (a, b) =>
        bandOrder[a.scored.band] - bandOrder[b.scored.band] ||
        // within a band, what the judge thinks is most urgent first: when the
        // run hits its budget, the items that got their brief are the ones
        // that needed it
        judgePriority(signalsFor(b.item)) - judgePriority(signalsFor(a.item)) ||
        b.scored.score - a.scored.score ||
        b.item.ts - a.item.ts,
    );
  // Automated MAIL gets read too, so the triage can be decisive about it: the
  // verdict either clears it (u=0, no ask -> marked read in Gmail) or lifts it
  // into the feed. Ranked strictly after real work and capped, so a flood of
  // newsletters can never starve a P0. Muted senders are excluded — a mute is
  // the owner's own decision and needs no second opinion.
  const automated = all.filter(
    ({ item, scored }) =>
      scored.band === "AUTO" && item.source === "gmail" && scored.why.includes("automated"),
  );
  /* An automated notice the judge has already settled — routine, asking
   * nothing, nobody waiting — needs no brief: there is no card for a brief to
   * be, and the clearing pass runs off the judge's verdict. That frees the
   * capped LLM reads for the automated mail it was NOT sure about.
   *
   * The second half of that sentence is a REQUIREMENT, not a description: a
   * card with no brief that also never gets cleared is invisible unread mail,
   * the exact limbo this triage exists to prevent. So the skip asks the real
   * clear decision — veto floor included — whether this very verdict would
   * clear it, and only skips when the clearing pass is switched on at all. */
  const settled = ({ item }: { item: CanonicalItem }): boolean => {
    const signals = signalsFor(item);
    if (!opts.autoClearGmail || !judgeSkipsDigest(signals)) return false;
    return (
      gmailClearPath(item, rules, {
        digestCurrent: false,
        digest: null,
        judge: signals,
        now: Date.now(),
      }) !== null
    );
  };
  const decided = automated.filter(settled);
  const autoMail = automated
    .filter((entry) => !settled(entry))
    .sort((a, b) => b.item.ts - a.item.ts)
    .slice(0, AUTO_TRIAGE_CAP);
  const candidates = [...work, ...autoMail];

  // Drop what the model has already refused for THIS exact content. Without
  // this, one unanswerable item comes back first on every run: a model call a
  // minute while a tab is open, forever. The counter is keyed by contentHash,
  // so an edit to the item earns it a fresh set of tries. Kept in app_settings
  // rather than a column on items: it is short-lived bookkeeping.
  // ONE prefix read, not one lookup per item: over a serverless connection a
  // per-item read would cost more time than the enrichment it guards
  const stored = await getSettingsByPrefix<EnrichAttempts>(
    db,
    `enrich.attempts:${userId.toLowerCase()}:`,
  );
  // rows with no tries left to count ({hash:"", tries:0}): dead weight on every read
  const zeroed = [...stored].filter(([, v]) => !v?.tries).map(([k]) => k).slice(0, 500);
  if (zeroed.length) {
    await deleteSettings(db, zeroed).catch(() => {});
    for (const k of zeroed) stored.delete(k);
  }
  const attempts = new Map<string, EnrichAttempts>();
  const scored: typeof candidates = [];
  for (const entry of candidates) {
    const seen = stored.get(enrichAttemptsKey(userId, entry.item.id));
    const fresh = seen?.hash === entry.item.contentHash;
    if (fresh && (seen?.tries ?? 0) >= MAX_ENRICH_ATTEMPTS) continue;
    attempts.set(
      entry.item.id,
      fresh && seen ? seen : { hash: entry.item.contentHash, tries: 0 },
    );
    scored.push(entry);
  }
  if (!scored.length) return { enriched: 0, pending: 0 };

  let enriched = 0;
  let lastError: string | undefined;
  const started = Date.now();
  /* Batches by the WEIGHT of their text, not only by count. Six cards with a
   * Linear task's 12k characters each can overrun the model deadline on a
   * slower model, and the next pass would take the same batch first, so no
   * brief would be written at all, new cards included. A heavy task goes
   * alone; a batch that still times out is split in half and tried again; a
   * single card that times out spends one of its tries, so it cannot hold up
   * the rest. */
  const items = scored.map((s) => s.item);
  for (let i = 0; i < items.length; ) {
    if (Date.now() - started > budgetMs) {
      lastError = "enrich budget exceeded";
      break;
    }
    let size = 0;
    let weight = 0;
    while (i + size < items.length && size < batchSize) {
      const w = briefWeight(items[i + size]!);
      if (size > 0 && weight + w > BATCH_WEIGHT) break;
      weight += w;
      size++;
    }
    let batch = items.slice(i, i + size);
    let attempt = await digestBatch(batch);
    while (!attempt.ok && attempt.timedOut && batch.length > 1 && Date.now() - started <= budgetMs) {
      batch = batch.slice(0, Math.ceil(batch.length / 2));
      attempt = await digestBatch(batch);
    }
    if (!attempt.ok) {
      lastError = attempt.error;
      if (!attempt.timedOut) break; // enricher unavailable: stop burning batches
      if (batch.length === 1) await countTry(batch[0]!);
    }
    i += batch.length;
  }
  return {
    enriched,
    pending: scored.length - enriched,
    ...(decided.length ? { skipped: decided.length } : {}),
    error: lastError,
  };

  async function countTry(item: CanonicalItem) {
    const prev = attempts.get(item.id) ?? { hash: item.contentHash, tries: 0 };
    const next = { hash: item.contentHash, tries: prev.tries + 1 };
    attempts.set(item.id, next);
    await setSetting(db, enrichAttemptsKey(userId, item.id), next).catch(() => {});
  }

  async function digestBatch(batch: CanonicalItem[]): Promise<{ ok: true } | { ok: false; error: string; timedOut: boolean }> {
    try {
      const digests = await enricher.digest(batch, memory);
      const answered = new Set<string>();
      for (const d of digests) {
        const item = batch.find((b) => b.id === d.id);
        if (!item) continue;
        answered.add(item.id);
        const digest: Digest = {
          gist: d.gist,
          ask: d.ask,
          context: d.context ?? "",
          action: d.action,
          u: d.u,
          ...(d.line ? { line: d.line } : {}),
          ...(d.type ? { type: d.type } : {}),
          // always stored, even empty: listPendingEnrichment re-briefs any
          // brief without it, so dropping it here re-briefs every open card
          // on every sync
          facts: d.facts ?? [],
          v: DIGEST_V,
        };
        await saveDigest(db, userId, item.id, item.contentHash, digest);
        enriched++;
      }
      // An item the model omitted keeps digestHash != contentHash, so
      // listPendingEnrichment hands it back first on the next run. Count the
      // refusals per content hash so it stops after MAX_ENRICH_ATTEMPTS
      // instead of buying a model call forever, and name them so the pattern
      // stays diagnosable in the cron log.
      const omitted = batch.filter((b) => !answered.has(b.id));
      for (const item of omitted) await countTry(item);
      if (omitted.length) {
        console.warn(
          `[enrich] model omitted ${omitted.length}:`,
          omitted.map((b) => b.id).join(", "),
        );
      }
      // an answered item's counter is spent bookkeeping — clear it so a later
      // edit starts clean
      // deleted, not zeroed: prefix reads load every row that exists
      const spent = [...answered].filter((id) => (attempts.get(id)?.tries ?? 0) > 0);
      await deleteSettings(
        db,
        spent.map((id) => enrichAttemptsKey(userId, id)),
      ).catch(() => {});
      return { ok: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return { ok: false, error, timedOut: /time ?out|aborted/i.test(error) };
    }
  }
}

/** Characters a brief's payload carries, roughly as buildItemPayload caps
 * them: a Linear task up to 6000 of discussion and 6000 of description, a
 * message 1400 and 3200. */
function briefWeight(item: CanonicalItem): number {
  const issue = item.source === "linear" && !!item.sourceMeta?.key;
  const msgs = [...(item.body.transcript ?? []), ...(item.body.thread ?? [])].reduce((n, m) => n + String(m.text ?? "").length, 0);
  return 400 + Math.min(msgs || (item.body.snippet ?? "").length, issue ? 6000 : 1400) + Math.min((item.body.full ?? "").length, issue ? 6000 : 3200);
}
/** What one model call may carry: two heavy messages, or one Linear task. */
const BATCH_WEIGHT = 9000;
