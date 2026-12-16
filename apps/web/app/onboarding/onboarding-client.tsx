"use client";

import { useEffect, useState } from "react";
import TuningFlow, { type TuningValues } from "@/components/TuningFlow";
import { useRouter } from "next/navigation";
import SourceIcon from "@/components/SourceIcon";
import { useIsCoarse } from "@/lib/use-coarse";

/* ============================================================
 * Onboarding: welcome → who you are → connect your tools →
 * how it works → first sync. Every step is skippable except the
 * profile; tools can be connected later on /connections.
 * ============================================================ */

type SourceKey = "linear" | "slack" | "gmail";

interface TestState {
  status: "idle" | "testing" | "ok" | "fail";
  detail?: string;
}

const STEPS = ["Welcome", "You", "Connect", "What matters", "How it works", "First sync"] as const;

export default function Onboarding({
  email,
  knownName,
  knownRole,
}: {
  email: string;
  knownName: string;
  knownRole: string;
}) {
  const router = useRouter();
  // touch device → the "how it works" step teaches taps, not keys
  const coarse = useIsCoarse();
  const [step, setStep] = useState(0);

  // profile
  const guessFirst = knownName.split(/\s+/)[0] || email.split(/[@.]/)[0];
  const [name, setName] = useState(knownName);
  const [firstName, setFirstName] = useState(guessFirst.charAt(0).toUpperCase() + guessFirst.slice(1));
  const [role, setRole] = useState(knownRole);
  const [slackUserId, setSlackUserId] = useState("");
  const [saving, setSaving] = useState(false);

  // connections
  const [linearKey, setLinearKey] = useState("");
  const [tests, setTests] = useState<Record<SourceKey, TestState>>({
    linear: { status: "idle" },
    slack: { status: "idle" },
    gmail: { status: "idle" },
  });

  /* what matters (personal tuning). Seeded from the profile, because saving an
   * empty form would WIPE the lists of someone who re-enters onboarding — the
   * flow always restarts at step 0, so that is the normal path, not an edge. */
  const [tuning, setTuning] = useState<TuningValues | null>(null);

  // first sync
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string>("");
  const [finishing, setFinishing] = useState(false);
  /** null until the server says whether an AI key is set */
  const [aiReady, setAiReady] = useState<boolean | null>(null);

  useEffect(() => {
    // preload existing state (returning half-onboarded user)
    void fetch("/api/profile")
      .then((r) => r.json())
      .then((d) => {
        if (d.profile) {
          setName(d.profile.name ?? "");
          setFirstName(d.profile.firstName ?? "");
          setRole(d.profile.role ?? "");
          setSlackUserId(d.profile.slackUserId ?? "");
        }
        const prefs = (d.profile?.prefs ?? {}) as {
          vips?: string[];
          focus?: string[];
          channels?: string[];
          defer?: string[];
          snoozeHour?: number;
        };
        setTuning({
          people: prefs.vips ?? [],
          focus: prefs.focus ?? [],
          channels: prefs.channels ?? [],
          defer: prefs.defer ?? [],
          startHour: typeof prefs.snoozeHour === "number" ? prefs.snoozeHour : null,
        });
        const s = d.sources ?? {};
        setTests((t) => ({
          ...t,
          ...(s.linear ? { linear: { status: "ok", detail: "Connected" } } : {}),
          ...(s.slack ? { slack: { status: "ok", detail: "Connected" } } : {}),
          ...(s.gmail ? { gmail: { status: "ok", detail: "Connected" } } : {}),
        }));
      })
      .catch(() => {});
    void fetch("/api/connections")
      .then((r) => r.json())
      .then((d) => setAiReady(!!d.ai?.available))
      .catch(() => {});
  }, []);

  const saveProfile = async (): Promise<boolean> => {
    if (!name.trim() || !firstName.trim()) return false;
    setSaving(true);
    const res = await fetch("/api/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: name.trim(),
        firstName: firstName.trim(),
        role: role.trim(),
        ...(slackUserId.trim() ? { slackUserId: slackUserId.trim() } : {}),
        linearUserEmail: email,
      }),
    });
    setSaving(false);
    return res.ok;
  };

  const saveAndTest = async (source: SourceKey, tokens: Record<string, string>) => {
    setTests((t) => ({ ...t, [source]: { status: "testing" } }));
    try {
      if (Object.keys(tokens).length) {
        const save = await fetch(`/api/connections/${source}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ tokens }),
        });
        if (!save.ok) throw new Error("could not save the key");
      }
      const res = await fetch(`/api/connections/${source}/test`, { method: "POST" });
      const j = await res.json();
      setTests((t) => ({
        ...t,
        [source]: { status: j.ok ? "ok" : "fail", detail: j.detail },
      }));
    } catch (e) {
      setTests((t) => ({
        ...t,
        [source]: { status: "fail", detail: e instanceof Error ? e.message : "failed" },
      }));
    }
  };

  const runFirstSync = async () => {
    setSyncing(true);
    setSyncResult("");
    try {
      const j = await fetch("/api/sync", { method: "POST" }).then((r) => r.json());
      const total = (j.sweeps ?? []).reduce(
        (n: number, s: { ingested?: number }) => n + (s.ingested ?? 0),
        0,
      );
      const enriched = j.enrich?.enriched ?? 0;
      setSyncResult(
        `Pulled ${total} item${total === 1 ? "" : "s"} from ${(j.sources ?? []).join(", ") || "your tools"}; ${enriched} briefed by AI.`,
      );
    } catch {
      setSyncResult("Sync hit an error — you can retry from the feed (Sync button).");
    }
    setSyncing(false);
  };

  const finish = async () => {
    setFinishing(true);
    await fetch("/api/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ onboarded: true }),
    });
    router.push("/");
  };

  const Status = ({ s }: { s: TestState }) => (
    <span className={"ob-status " + s.status}>
      {s.status === "idle" && "not connected"}
      {s.status === "testing" && "checking…"}
      {s.status === "ok" && `✓ ${s.detail ?? "connected"}`}
      {s.status === "fail" && `✕ ${s.detail ?? "failed"}`}
    </span>
  );

  return (
    <div className="ob-wrap">
      <div className="ob-card glass">
        <div className="ob-steps">
          {STEPS.map((s, i) => (
            <span key={s} className={"ob-step" + (i === step ? " on" : i < step ? " done" : "")}>
              {s}
            </span>
          ))}
        </div>

        {step === 0 && (
          <div className="ob-body">
            <h1 className="ob-title">Mission Control</h1>
            <p className="ob-lead">
              One feed for everything that needs you. Email, Slack and Linear come in as cards —
              read in full by AI and handed to you as a brief: what happened, what's decided,
              what needs <i>you</i>.
            </p>
            <ul className="ob-points">
              <li><b>One card at a time.</b> Decide in seconds: Done, No or Later. All on the keyboard.</li>
              <li><b>It acts for you.</b> When the assistant has a plan for a card, it says what it will do and waits for one key. Nothing is sent without your approval.</li>
              <li><b>Two-way sync.</b> Read something in Gmail or Linear and the card resolves itself. Done here marks it read there.</li>
              <li><b>It learns you.</b> Your decisions teach it what matters and how you write. When it gets something wrong, say so and it applies that next time.</li>
            </ul>
            <div className="ob-actions">
              <button className="primary" onClick={() => setStep(1)}>Set up my account →</button>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="ob-body">
            <h2 className="ob-h2">Who you are</h2>
            <p className="ob-hint">Signed in as <b>{email}</b>. The AI uses this to write in your voice and spot what's addressed to you.</p>
            <label className="ob-label">Full name
              <input className="ob-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="First and last name" />
            </label>
            <label className="ob-label">First name (how teammates call you)
              <input className="ob-input" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
            </label>
            <label className="ob-label">Role
              <input className="ob-input" value={role} onChange={(e) => setRole(e.target.value)} placeholder="e.g. Operations lead" />
            </label>
            <label className="ob-label">Slack member ID <span className="ob-opt">optional, found by itself once Slack is connected</span>
              <input className="ob-input" value={slackUserId} onChange={(e) => setSlackUserId(e.target.value)} placeholder="U0123ABCDEF" />
              <span className="ob-help">Slack → your profile → ⋯ → “Copy member ID”</span>
            </label>
            <div className="ob-actions">
              <button onClick={() => setStep(0)}>← Back</button>
              <button
                className="primary"
                disabled={saving || !name.trim() || !firstName.trim()}
                onClick={async () => {
                  if (await saveProfile()) setStep(2);
                }}
              >
                {saving ? "Saving…" : "Continue →"}
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="ob-body">
            <h2 className="ob-h2">Connect your tools</h2>
            <p className="ob-hint">Connect what you use — you can add the rest later on the Connections screen. Keys are encrypted at rest and visible only to you.</p>

            <div className="ob-conn">
              <div className="ob-connhead">
                <SourceIcon source="linear" size={18} className="ob-connicon" />
                <b>Linear</b> <Status s={tests.linear} />
              </div>
              <p className="ob-help">
                Personal API key: <a href="https://linear.app/settings/account/security" target="_blank" rel="noreferrer">Linear → Settings → Security & access → API keys</a>
              </p>
              <p className="ob-help ob-autoclear-note">
                Mission Control will show every Linear notification. You can turn on auto-clearing later, under Inbox auto-clear in the avatar menu.
              </p>
              <div className="ob-row">
                <input className="ob-input" type="password" placeholder="lin_api_…" value={linearKey} onChange={(e) => setLinearKey(e.target.value)} />
                <button className="small" disabled={!linearKey.trim()} onClick={() => void saveAndTest("linear", { apiKey: linearKey.trim() })}>Save & test</button>
              </div>
            </div>

            <div className="ob-conn">
              <div className="ob-connhead">
                <SourceIcon source="slack" size={18} className="ob-connicon" />
                <b>Slack</b> <Status s={tests.slack} />
              </div>
              <p className="ob-help">One click — Slack asks you to allow reading your mentions and DMs, and (after your approval) replying and marking conversations read.</p>
              <div className="ob-row">
                <a href="/api/connections/slack/authorize"><button className="small">Connect Slack →</button></a>
                <button className="ghost small" onClick={() => void saveAndTest("slack", {})}>Re-check</button>
              </div>
            </div>

            <div className="ob-conn">
              <div className="ob-connhead">
                <SourceIcon source="gmail" size={18} className="ob-connicon" />
                <b>Gmail</b> <Status s={tests.gmail} />
              </div>
              <p className="ob-help">One click — Google will ask you to allow read, send and mark-read for your own mailbox.</p>
              <div className="ob-row">
                <a href="/api/connections/gmail/authorize"><button className="small">Connect Gmail →</button></a>
                <button className="ghost small" onClick={() => void saveAndTest("gmail", {})}>Re-check</button>
              </div>
            </div>

            <div className="ob-conn">
              <div className="ob-connhead">
                <b>AI</b>{" "}
                {aiReady !== null && (
                  <span className={"ob-status " + (aiReady ? "ok" : "idle")}>{aiReady ? "✓ key active" : "no key yet"}</span>
                )}
              </div>
              <p className="ob-help">Briefs and drafts run on an OpenAI or Anthropic key. If your company already set one there is nothing to do here; you can add your own later in Connections.</p>
            </div>

            <div className="ob-actions">
              <button onClick={() => setStep(1)}>← Back</button>
              <button className="primary" onClick={() => setStep(3)}>Continue →</button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="ob-body">
            <h2 className="ob-h2">What matters to you</h2>
            <p className="ob-hint">
              Your queue is yours: tell the app who you can&apos;t keep waiting and what you are
              driving, by talking or by typing. You can change any of it later from the menu, and
              none of it affects what your colleagues see.
            </p>
            {/* nothing renders until the profile answered: mounting with an
                empty form and saving it would erase what is already stored */}
            {tuning ? (
              <TuningFlow mode="onboarding" initial={tuning} onSaved={() => setStep(4)} />
            ) : (
              <div className="inlineload">
                <div className="minispin"></div> Loading what you already set…
              </div>
            )}
            <div className="ob-actions">
              <button onClick={() => setStep(2)}>← Back</button>
              <button onClick={() => setStep(4)}>Skip for now →</button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="ob-body">
            <h2 className="ob-h2">How it works</h2>
            <ul className="ob-points">
              <li><b>One list.</b> <b>Needs you</b> is what only you can do: answer someone, make a call. <b>I&apos;ll handle</b> is what the assistant has a plan for: it waits for one key.</li>
              {coarse ? (
                <>
                  <li><b>Thumb first.</b> The buttons under each card do the same as the keys: Do it, No, Later. Swipe right for Done, left for Later.</li>
                </>
              ) : (
                <>
                  <li><b>Left hand only.</b> <span className="kbd">D</span> do it · <span className="kbd">X</span> no, then a digit says why · <span className="kbd">W</span> later · <span className="kbd">Z</span> undo · <span className="kbd">A</span>/<span className="kbd">E</span> move. <span className="kbd">?</span> lists every key.</li>
                  <li><b>Answer in the source.</b> <span className="kbd">G</span> opens the card in Slack, Linear or Gmail. Reply or change it there; the card closes here within minutes.</li>
                </>
              )}
              <li><b>Done syncs back.</b> Done here marks the notification read in Linear and the thread read in Gmail and Slack. Reading something there closes the card here within minutes.</li>
              <li><b>It learns.</b> Every yes and no is counted per rule. The Assistant page shows where it agrees with you and where it was wrong. Your approved drafts teach it your writing style.</li>
            </ul>
            <div className="ob-actions">
              <button onClick={() => setStep(3)}>← Back</button>
              <button className="primary" onClick={() => setStep(5)}>Continue →</button>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="ob-body">
            <h2 className="ob-h2">First sync</h2>
            <p className="ob-hint">Pull your last few days from the connected tools and let the AI brief everything. Takes 10–60 seconds.</p>
            <div className="ob-actions" style={{ marginTop: 6 }}>
              <button className="primary" disabled={syncing} onClick={() => void runFirstSync()}>
                {syncing ? "Syncing…" : "Run first sync"}
              </button>
            </div>
            {syncResult && <p className="ob-syncres">{syncResult}</p>}
            <div className="ob-actions" style={{ marginTop: 22 }}>
              <button onClick={() => setStep(4)}>← Back</button>
              <button className="primary" disabled={finishing} onClick={() => void finish()}>
                {finishing ? "Opening…" : "Enter Mission Control →"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
