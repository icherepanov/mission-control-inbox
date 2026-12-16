/* ============================================================
 * The judge pass: canonical items → calibrated signals.
 *
 * One request carries a batch of items as the state and five
 * questions per item. The questions are independent and run in
 * parallel against that one state, so a batch of six costs one
 * fast round trip. That is why this pass can look at everything a
 * sweep brings in, while the LLM brief is limited to a few items a
 * run.
 *
 * Every instruction below is written for a model that reads
 * LITERALLY and does not infer intent from a label: it states the
 * question, then names the boundary cases on both sides. The
 * documented failure modes are all avoided (no counting, no date
 * arithmetic, no indirection), so each question is a single
 * judgement about text that is already in front of it, and the
 * item's age is passed in as a number rather than left to be
 * worked out from a timestamp.
 * ============================================================ */

import {
  personName,
  senderOrg,
  type CanonicalItem,
  type JudgeSignals,
} from "@mission-control/core";
import { DecisionsUnavailableError, type DecisionClient, type NoulQuestion } from "./decisions";

/** Items per request. Six matches the digest batch, keeps the state far
 * inside the 32k context with room for long mail, and keeps one bad
 * request from costing a whole sweep's answers. */
export const JUDGE_BATCH = 6;

/** Per item, in the state. Kept short on purpose: the documented advice is
 * to give the model the facts the question needs and nothing else. */
const TEXT_CAP = 700;

interface StateEntry {
  ref: string;
  source: string;
  kind: string;
  from: string;
  from_org?: string;
  title: string;
  text: string;
  hours_old: number;
}

/** The five questions, in the order they are asked about every item. */
const QUESTIONS = [
  {
    field: "needsOwner",
    id: "owner",
    ask: (owner: string) =>
      `Does this item require ${owner} personally to reply, decide, approve, or do something themselves? ` +
      `Answer yes when it asks ${owner} a question, waits on their answer, approval or signature, assigns them work, ` +
      `or reports a problem that is theirs to fix. Answer no when it only tells them something, when somebody else is ` +
      `the person who has to act, when it is a machine-generated notice, or when the exchange has already concluded.`,
  },
  {
    field: "nothingPending",
    id: "pending",
    ask: (owner: string) =>
      `Is this item purely informational, with nothing left for anyone to do, answer or pay? ` +
      `Answer yes for receipts, confirmations of something already done, status and delivery notices, newsletters, ` +
      `marketing mail, and conversations that have reached their end. Answer no whenever somebody is still waiting ` +
      `on a reply, a decision, a payment, a signature, a fix, or an attendance answer, including when the person ` +
      `waiting is not ${owner}.`,
  },
  {
    field: "routine",
    id: "routine",
    ask: () =>
      `Is this a routine machine-generated notice? Answer yes for subscription and delivery receipts, platform ` +
      `digests, newsletters, marketing mail, calendar echoes, automated build, monitoring and system alerts. ` +
      `Answer no when a person wrote it individually, and no when it reports something broken, unpaid, rejected ` +
      `or expiring that somebody has to handle.`,
  },
  {
    field: "sensitive",
    id: "sensitive",
    ask: () =>
      `Does this item involve money, payment details, credentials, account security, or a legal or contractual ` +
      `consequence? Answer yes for invoices and bills, payment failures and refunds, login or verification codes, ` +
      `password resets, suspicious-activity and fraud warnings, contracts, terms that are changing, and signature ` +
      `requests. Answer no for ordinary work discussion, product news, and scheduling.`,
  },
  {
    field: "today",
    id: "today",
    ask: (owner: string) =>
      `Would something real go wrong if ${owner} saw this a day later than now? Answer yes when a deadline, a ` +
      `meeting, a customer, a payment, an outage or a release is at stake within about a day, or when somebody is ` +
      `blocked and waiting on ${owner}. Answer no when it could wait a week with no harm done, and no when nothing is ` +
      `being asked of ${owner} at all.`,
  },
] as const;

type Field = (typeof QUESTIONS)[number]["field"];

/** A calibrated probability that means what it says converts to a level
 * here, in our code, rather than being asked for as one: the documented
 * weakness is degrees ("how urgent, 1-4"), the documented strength is a
 * yes/no about a described situation. */
function levelFrom(owner: number, today: number): { u: 0 | 1 | 2 | 3; uConf: number } {
  let u: 0 | 1 | 2 | 3 = 0;
  if (today >= 0.7 && owner >= 0.7) u = 3;
  else if (owner >= 0.85 || (today >= 0.5 && owner >= 0.5)) u = 2;
  else if (owner >= 0.4 || today >= 0.4) u = 1;
  /* Confidence is distance from the coin flip, which for a calibrated noul is
   * exactly what it sounds like: 0.02 and 0.98 are both near-certain answers,
   * 0.5 is the model saying it does not know, and a 0.5 must never move a
   * band or clear an email. */
  const uConf = Math.max(Math.abs(owner - 0.5), Math.abs(today - 0.5)) * 2;
  return { u, uConf: Math.min(1, Math.round(uConf * 100) / 100) };
}

function stateEntry(item: CanonicalItem, ref: string, ownDomain: string | undefined, now: number): StateEntry {
  const msgs = item.body.transcript ?? item.body.thread;
  const convo = msgs?.length
    ? msgs.map((m) => `${m.me ? "owner" : personName(m.from)}: ${m.text}`).join("\n")
    : (item.body.snippet ?? "");
  const org = senderOrg(item.from.email, ownDomain);
  return {
    ref,
    source: item.source,
    kind: item.kind,
    from: personName(item.from.name),
    ...(org ? { from_org: org } : {}),
    title: item.title,
    text: convo.length > TEXT_CAP ? "…" + convo.slice(-TEXT_CAP) : convo,
    // given, not derived: date arithmetic is a known weakness
    hours_old: Math.max(0, Math.round((now - item.ts) / 36e5)),
  };
}

export interface JudgePassOptions {
  ownerFirst: string;
  ownDomain?: string;
  now?: number;
  /** stop after this many requests, whatever is left unjudged */
  maxCalls?: number;
}

export interface JudgePassResult {
  signals: Map<string, JudgeSignals>;
  calls: number;
  ms: number;
  /** what the provider says this pass cost, summed; absent if it says nothing */
  cost?: number;
  /** the pass stopped early; the signals collected so far still stand */
  error?: string;
}

/**
 * Judge a list of items. Never throws: a failed batch simply has no
 * answers, and every caller must already work without them.
 *
 * A credential or malformed-request failure aborts the pass, because more
 * identical 401s tell nobody anything new. A timeout or a 429 only costs
 * that batch.
 */
export async function judgeItems(
  items: CanonicalItem[],
  client: DecisionClient,
  opts: JudgePassOptions,
): Promise<JudgePassResult> {
  const now = opts.now ?? Date.now();
  const signals = new Map<string, JudgeSignals>();
  const started = Date.now();
  let calls = 0;
  let cost: number | undefined;
  let error: string | undefined;

  for (let i = 0; i < items.length; i += JUDGE_BATCH) {
    if (opts.maxCalls !== undefined && calls >= opts.maxCalls) {
      error = "judge call budget reached";
      break;
    }
    const batch = items.slice(i, i + JUDGE_BATCH);
    const state: StateEntry[] = [];
    const questions: Record<string, NoulQuestion> = {};
    batch.forEach((item, n) => {
      const ref = `i${n}`;
      state.push(stateEntry(item, ref, opts.ownDomain, now));
      for (const q of QUESTIONS) {
        questions[`${q.id}_${ref}`] = {
          type: "noul",
          // the item is named in every question: the questions are answered
          // independently and share nothing but the state
          instructions:
            `Consider only the entry in the state whose "ref" field is "${ref}". ` +
            q.ask(opts.ownerFirst),
        };
      }
    });

    try {
      const res = await client.decide({ state, questions });
      calls++;
      if (res.cost !== undefined) cost = (cost ?? 0) + res.cost;
      batch.forEach((item, n) => {
        const ref = `i${n}`;
        const got: Partial<Record<Field, number>> = {};
        for (const q of QUESTIONS) {
          const v = res.answers[`${q.id}_${ref}`];
          if (typeof v === "number") got[q.field] = v;
        }
        // all five or none: a partial answer set would put a threshold on a
        // default value, and every default here is a guess
        if (Object.keys(got).length !== QUESTIONS.length) return;
        const { u, uConf } = levelFrom(got.needsOwner!, got.today!);
        signals.set(item.id, {
          hash: item.contentHash,
          ts: now,
          needsOwner: got.needsOwner!,
          nothingPending: got.nothingPending!,
          routine: got.routine!,
          sensitive: got.sensitive!,
          u,
          uConf,
          model: res.model,
        });
      });
    } catch (e) {
      const kind = e instanceof DecisionsUnavailableError ? e.kind : "unknown";
      error = e instanceof Error ? e.message : String(e);
      if (kind === "credential" || kind === "request") break;
    }
  }

  return {
    signals,
    calls,
    ms: Date.now() - started,
    ...(cost !== undefined ? { cost } : {}),
    ...(error ? { error } : {}),
  };
}
