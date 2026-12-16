"use client";

import { useState } from "react";
import { cleanPersonalList } from "@mission-control/core";
import MicButton from "./MicButton";
import { api } from "@/lib/api-client";

/* ============================================================
 * "What matters to me" — the one screen where a person tunes their
 * own feed, by talking or by typing.
 *
 * The same component runs inside onboarding and behind the menu
 * item, because re-tuning six months in is the same act as tuning
 * on day one.
 *
 * Two rules it exists to keep:
 *  - Nothing is applied from speech alone. Every answer becomes
 *    chips the person can see and delete before they save.
 *  - Nothing here can hide a colleague's mail. These five fields
 *    are the whole personal surface (see applyUserPrefs); the org
 *    filters stay with the owner.
 * ============================================================ */

export interface TuningValues {
  people: string[];
  focus: string[];
  channels: string[];
  defer: string[];
  startHour: number | null;
}

interface Proposal extends Partial<TuningValues> {
  role?: string | null;
  summary?: string;
}

type ListKey = "people" | "focus" | "channels" | "defer";

const SECTIONS: {
  key: ListKey;
  label: string;
  question: string;
  help: string;
  placeholder: string;
}[] = [
  {
    key: "people",
    label: "People I can't keep waiting",
    question: "Who must never wait on you?",
    help: "Anything from them goes to the top of your queue, and never gets cleared as noise.",
    placeholder: "e.g. your manager's name, sam@example.com",
  },
  {
    key: "focus",
    label: "What I'm driving right now",
    question: "What are you working on this month?",
    help: "Projects, campaigns, accounts. Cards that mention them come up the queue.",
    placeholder: "e.g. website redesign, hiring",
  },
  {
    key: "channels",
    label: "Slack channels that are my work",
    question: "Which Slack channels are actually your work?",
    help: "Messages in these count for more than the rest of Slack.",
    placeholder: "e.g. product-launch, team-daily",
  },
  {
    key: "defer",
    label: "What can wait",
    question: "What can always wait until you have time?",
    help:
      "These slip down the queue. They are never hidden, and this can't touch security, " +
      "money, or anything assigned to you.",
    placeholder: "e.g. recruiting, office admin",
  },
];

const FREEFORM_QUESTION =
  "Tell me about your work: who you can't keep waiting, what you're driving, " +
  "which Slack channels matter, and what can wait.";

export default function TuningFlow({
  initial,
  mode,
  onSaved,
}: {
  initial: TuningValues;
  /** onboarding gets a "Continue" affordance, the page gets "Save" */
  mode: "onboarding" | "page";
  onSaved?: () => void;
}) {
  /* Whatever the caller hands over goes through the SAME cleaner the write
   * boundary uses: an entry that boundary would refuse, shown here as a chip,
   * would fail the whole save and take every other answer with it. */
  const [values, setValues] = useState<TuningValues>(() => ({
    people: cleanPersonalList(initial.people),
    focus: cleanPersonalList(initial.focus),
    channels: cleanPersonalList(initial.channels),
    defer: cleanPersonalList(initial.defer, "defer"),
    startHour: initial.startHour,
  }));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** typed-answer boxes, per section key and for the free-form one */
  const [typing, setTyping] = useState<Record<string, string>>({});
  const [openType, setOpenType] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** what the last successful save actually wrote; null until then. Compared
   * with the current values, so an edit after saving can be saved too (a
   * plain "saved" flag would keep the button disabled). */
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  /** true once anything came from speech, so the profile records how it was set */
  const [spoke, setSpoke] = useState(false);
  /** on its own page each half is a card; inside onboarding the card is the step */
  const box = mode === "page" ? "pagecard" : "tune-plain";

  /** text sitting in a section box that nobody pressed Add on yet */
  const pendingDrafts = () =>
    (Object.entries(drafts) as [ListKey, string][]).filter(([, v]) => v.trim() !== "");
  const baseline = savedSnapshot ?? JSON.stringify(initial);
  const dirty =
    JSON.stringify(values) !== baseline || pendingDrafts().length > 0 || (spoke && !savedSnapshot);

  /** the key applyUserPrefs dedupes on, so two chips can never collapse into
   * one on reload and look like a lost setting */
  const dedupeKey = (entry: string) => entry.trim().replace(/^#/, "").trim().toLowerCase();

  /** The ONE gate every entry passes, whether it arrived via Add or was still
   * sitting in the box at Save: clean (length, defer-veto), then dedupe into
   * the existing list. Returns what survived; null = everything was filtered
   * (the caller decides whether that deserves the friendly error). */
  const mergeInto = (list: string[], key: ListKey, raw: string[]): string[] | null => {
    const entries = cleanPersonalList(raw, key === "defer" ? "defer" : "other");
    if (!entries.length) return null;
    const seen = new Set(list.map(dedupeKey));
    const add: string[] = [];
    for (const entry of entries) {
      const k = dedupeKey(entry);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      add.push(entry.trim());
    }
    return add.length ? [...list, ...add] : list;
  };

  const filteredError = (key: ListKey) =>
    key === "defer"
      ? "That one can't be parked: security, money, legal and outages always come through."
      : "Too short to match anything — three characters or more.";

  const addTo = (key: ListKey, raw: string[]) => {
    const merged = mergeInto(values[key], key, raw);
    if (merged === null) {
      if (raw.length) setError(filteredError(key));
      return;
    }
    setValues((v) => ({ ...v, [key]: merged }));
  };

  const remove = (key: ListKey, entry: string) =>
    setValues((v) => ({ ...v, [key]: v[key].filter((e) => e !== entry) }));

  const addDraft = (key: ListKey) => {
    const raw = (drafts[key] ?? "").trim();
    if (!raw) return;
    addTo(
      key,
      raw
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
    );
    setDrafts((d) => ({ ...d, [key]: "" }));
  };

  /** One answer — spoken or typed — becomes chips in whichever lists it filled. */
  const interpret = async (question: string, transcript: string, only?: ListKey) => {
    setBusy(only ?? "all");
    setError(null);
    setNote(null);
    try {
      const json = await api<Record<string, unknown>>("/api/ai/tune", {
        method: "POST",
        body: { question, transcript },
        fallback: "Could not read that",
      });
      const p = (json.proposal ?? {}) as Proposal;
      // a per-section answer only ever fills THAT section: asked who matters,
      // a name must not also become a project
      if (only) addTo(only, p[only] ?? []);
      else {
        for (const s of SECTIONS) addTo(s.key, p[s.key] ?? []);
        if (typeof p.startHour === "number") {
          setValues((v) => ({ ...v, startHour: p.startHour as number }));
        }
      }
      setNote(p.summary || "Added what I understood — edit anything below.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that");
    } finally {
      setBusy(null);
    }
  };

  const heard = (question: string, only?: ListKey) => async (text: string) => {
    setSpoke(true);
    await interpret(question, text, only);
  };

  const submitTyped = async (question: string, key: string, only?: ListKey) => {
    const text = (typing[key] ?? "").trim();
    if (!text) return;
    setTyping((t) => ({ ...t, [key]: "" }));
    setOpenType(null);
    await interpret(question, text, only);
  };

  const save = async () => {
    // nothing to write, but the button still says "continue" — in onboarding
    // that is a person telling us they have no answers today, not a dead end
    if (!dirty) {
      onSaved?.();
      return;
    }
    // Whatever is still sitting in a section box counts: typing "recruiting"
    // and pressing Save (without Add) has to save recruiting, not drop it.
    // Through the SAME cleaner as Add: a too-short or defer-vetoed draft would
    // make the API refuse the whole PUT and lose every other answer in it.
    const sent: TuningValues = { ...values };
    for (const [key, raw] of pendingDrafts()) {
      const merged = mergeInto(sent[key], key, raw.split(",").map((p) => p.trim()).filter(Boolean));
      if (merged === null) {
        setError(filteredError(key));
        return; // the draft is still in the box, nothing was lost
      }
      sent[key] = merged;
    }
    setValues(sent);
    setDrafts({});
    setBusy("save");
    setError(null);
    try {
      await api("/api/profile", {
        method: "PUT",
        body: {
          prefs: {
            vips: sent.people,
            focus: sent.focus,
            channels: sent.channels,
            defer: sent.defer,
            // null on purpose: an emptied field means "use the workspace
            // default again", and omitting the key would leave the old hour
            snoozeHour: sent.startHour,
            tunedAt: Date.now(),
            tunedBy: spoke ? "voice" : "form",
          },
        },
        fallback: "Could not save",
      });
      setSavedSnapshot(JSON.stringify(sent));
      setNote("Saved. Your next sync scores with this.");
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  const typeBox = (question: string, key: string, only?: ListKey, placeholder?: string) =>
    openType === key && (
      <div className="rowline">
        <textarea
          className="voicedraft"
          rows={2}
          autoFocus
          value={typing[key] ?? ""}
          placeholder={placeholder ?? "Type your answer"}
          onChange={(e) => setTyping((t) => ({ ...t, [key]: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void submitTyped(question, key, only);
            }
          }}
        />
        <button className="small primary" onClick={() => void submitTyped(question, key, only)}>
          Read it
        </button>
      </div>
    );

  return (
    <>
      <div className={box}>
        {mode === "page" && <h2>Tell me how you work</h2>}
        <div className="hint">
          Say it in one go and I'll sort it out, or fill the four lists below by hand. Nothing
          changes until you save, and none of it can hide a colleague's mail.
        </div>
        <div className="tune-freeform">
          <MicButton
            size="big"
            label="Talk to me"
            hint={FREEFORM_QUESTION}
            onText={heard(FREEFORM_QUESTION)}
            disabled={busy !== null}
          />
          <button className="small ghost" onClick={() => setOpenType(openType === "all" ? null : "all")}>
            or type it
          </button>
        </div>
        {typeBox(FREEFORM_QUESTION, "all", undefined, "My manager can never wait. I'm driving the website redesign…")}
        {busy === "all" && <div className="hint">Reading that…</div>}
        {note && !error && <div className="tune-note">{note}</div>}
        {error && (
          <div className="hint" style={{ color: "var(--p1)" }}>
            {error}
          </div>
        )}
      </div>

      <div className={box}>
        {SECTIONS.map((s) => (
          <div key={s.key} className="tune-sec">
            <label>{s.label}</label>
            <div className="hint">{s.help}</div>
            <div className="chips">
              {values[s.key].map((entry) => (
                <span className="chip" key={entry}>
                  {entry}
                  <button
                    className="chip-x"
                    onClick={() => remove(s.key, entry)}
                    aria-label={`Remove ${entry}`}
                    title={`Remove ${entry}`}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            <div className="rowline">
              <input
                value={drafts[s.key] ?? ""}
                placeholder={s.placeholder}
                onChange={(e) => setDrafts((d) => ({ ...d, [s.key]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addDraft(s.key);
                  }
                }}
                style={{ flex: 1 }}
              />
              <button className="small" onClick={() => addDraft(s.key)}>
                Add
              </button>
              <MicButton
                label="Say it"
                hint={s.question}
                onText={heard(s.question, s.key)}
                disabled={busy !== null}
              />
            </div>
            {busy === s.key && <div className="hint">Reading that…</div>}
          </div>
        ))}

        <div className="tune-sec">
          <label>My day starts at</label>
          <div className="hint">
            A card you park until tomorrow comes back at this hour, in your timezone.
          </div>
          <div className="rowline">
            <input
              type="number"
              min={0}
              max={23}
              step={1}
              value={values.startHour ?? ""}
              placeholder="9"
              onChange={(e) =>
                setValues((v) => ({
                  ...v,
                  startHour:
                    e.target.value === ""
                      ? null
                      : Math.max(0, Math.min(23, Math.round(+e.target.value))),
                }))
              }
              style={{ width: 90 }}
            />
            <span className="hint">o'clock</span>
          </div>
        </div>

        <div className="rowline" style={{ marginTop: 18 }}>
          <button
            className="primary"
            onClick={() => void save()}
            disabled={busy !== null || (mode === "page" && !dirty)}
          >
            {busy === "save"
              ? "Saving…"
              : savedSnapshot && !dirty
                ? "Saved"
                : mode === "onboarding"
                  ? "Save and continue"
                  : "Save"}
          </button>
          {mode === "page" && savedSnapshot && !dirty && (
            <span className="hint">Your next sync scores with this.</span>
          )}
        </div>
      </div>
    </>
  );
}
