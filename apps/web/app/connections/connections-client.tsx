"use client";

import { useCallback, useEffect, useState } from "react";
import SourceIcon from "@/components/SourceIcon";

/* ============================================================
 * Connections screen: plug in the three sources + AI provider
 * keys from the UI. Secrets are stored encrypted server-side;
 * the API only ever returns masked previews.
 * ============================================================ */

interface FieldInfo {
  preview: string | null;
  origin: "saved" | "env" | null;
}
interface SourceInfo {
  connected: boolean;
  fields: Record<string, FieldInfo>;
  /** the last sweep of this lane FAILED — "credentials exist" and "sync
   * works" are different truths, and the page must show both */
  syncError?: string;
  syncErrorTs?: number;
  /** what the failure looks like: a dead key, the service not answering, or
   * something we cannot classify — decides what the page tells the person */
  syncErrorKind?: "credential" | "transient" | "unknown";
  /** consecutive failed sweeps */
  syncFailures?: number;
  /** the last sweep WORKED, but a feature of this lane is degraded */
  syncWarning?: string;
  syncWarningTs?: number;
  /** Slack only: required scopes this token was never granted, and what
   * each one breaks — read live from Slack on every page load */
  missingScopes?: { scope: string; breaks: string }[];
}
interface ConnectionsInfo {
  sources: {
    gmail: SourceInfo;
    slack: SourceInfo;
    linear: SourceInfo;
  };
  ai: {
    provider: "anthropic" | "openai";
    available: boolean;
    overrides: Record<string, string>;
    routes: Record<string, { provider: string; model: string }>;
    defaults: Record<string, Record<string, { provider: string; model: string }>>;
    fields: Record<string, FieldInfo>;
    judge?: {
      mode: JudgeMode;
      provider: DecisionProvider;
      model: string;
      available: boolean;
      models: Record<string, string[]>;
    };
  };
}

type JudgeMode = "off" | "shadow" | "on";
type DecisionProvider = "openrouter" | "typesafe";

/** What to fall back to when the server's reply carries no judge block — an
 * older deployment answering a newer bundle, or the other way round. A page
 * that throws here would take the whole Connections screen with it. */
const JUDGE_OFF: NonNullable<ConnectionsInfo["ai"]["judge"]> = {
  mode: "off",
  provider: "openrouter",
  model: "~typesafe/jev-latest",
  available: false,
  models: { openrouter: ["~typesafe/jev-latest"], typesafe: ["jev-latest"] },
};

/** What each mode actually does, in the words the person choosing needs. */
const JUDGE_MODES: { mode: JudgeMode; label: string; hint: string }[] = [
  { mode: "off", label: "Off", hint: "No decision calls at all." },
  {
    mode: "shadow",
    label: "Shadow",
    hint: "Runs on every sweep and records what it would have done. Nothing in the feed changes. This is how the thresholds get checked against your own inbox.",
  },
  {
    mode: "on",
    label: "On",
    hint: "Answers set the band for cards with no brief yet, clear routine mail without spending an LLM read, and decide which items are worth a brief. The never-clear floor still outranks it.",
  },
];

const AI_TASKS = ["digest", "extract", "draft_reply", "decide", "review", "learning_pass"] as const;

function Dot({ on, failing }: { on: boolean; failing?: boolean }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: 9,
        height: 9,
        borderRadius: "50%",
        // a lane whose sweeps fail is NOT green, whatever is stored
        background: failing ? "var(--p0)" : on ? "var(--ok)" : "var(--faint)",
        marginRight: 8,
      }}
    />
  );
}

/** The last sweep of this source failed — say so where the key is edited,
 * with the actual error, instead of a green dot over a dead lane. */
function SyncFail({ s }: { s: SourceInfo }) {
  if (!s.syncError) return null;
  const when = s.syncErrorTs ? ` (${new Date(s.syncErrorTs).toLocaleTimeString()})` : "";
  const kind = s.syncErrorKind ?? "unknown";
  const n = s.syncFailures ?? 1;
  return (
    <div
      className="hint"
      data-testid="syncfail"
      data-kind={kind}
      style={{ marginTop: 6, color: "var(--p0)", fontWeight: "var(--fw-semibold)" }}
    >
      {kind === "credential" ? (
        <>
          ⚠ Last sync failed: {s.syncError}
          {when} — the stored credential was rejected. Fix the key below, or Disconnect to fall
          back.
        </>
      ) : kind === "transient" ? (
        <>
          ⚠ Not answering: {n} syncs in a row failed with “{s.syncError}”{when}. This is the
          service or the network, not your key — nothing to change here. It clears by itself on
          the next successful sync; Test checks right now.
        </>
      ) : (
        <>
          ⚠ Last sync failed: {s.syncError}
          {when} — {n > 1 ? `${n} in a row. ` : ""}Press Test: a rejected key says so in plain
          words, anything else is on the service's side and retries every sync.
        </>
      )}
    </div>
  );
}

/** The lane works, but a feature is off — a token granted before a scope was
 * asked for. Amber, with the fix next to it, where a red "sync failed" would
 * be a lie and a log line would be invisible. */
function SyncWarn({ s }: { s: SourceInfo }) {
  const scopes = s.missingScopes ?? [];
  if (!scopes.length && !s.syncWarning) return null;
  return (
    <div className="hint syncwarn" data-testid="syncwarn">
      {scopes.length ? (
        <>
          ⚠ Reconnect Slack once — this token was granted before we asked for{" "}
          {scopes.map((m, i) => (
            <span key={m.scope}>
              {i ? ", " : ""}
              <code>{m.scope}</code>
              {m.breaks ? ` (${m.breaks})` : ""}
            </span>
          ))}
          . Until then those features stay off; everything else keeps working. Reconnecting
          re-consents the same account, nothing else changes.
        </>
      ) : (
        <>
          ⚠ {s.syncWarning}
          {s.syncWarningTs ? ` (${new Date(s.syncWarningTs).toLocaleTimeString()})` : ""}
        </>
      )}
    </div>
  );
}

function Field({
  label,
  info,
  value,
  onChange,
  secret = true,
  placeholder,
}: {
  label: string;
  info?: FieldInfo;
  value: string;
  onChange: (v: string) => void;
  secret?: boolean;
  placeholder?: string;
}) {
  const hint = info?.preview
    ? `current: ${info.preview}${info.origin === "env" ? " (from env)" : ""} — leave blank to keep`
    : (placeholder ?? "not set");
  return (
    <>
      <label>{label}</label>
      <input
        type={secret ? "password" : "text"}
        className="conninput"
        value={value}
        placeholder={hint}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </>
  );
}

function StatusLine({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return (
    <div
      className="hint"
      style={{ marginTop: 8, color: msg.ok ? "var(--ok)" : "var(--p0)", fontWeight: "var(--fw-semibold)" }}
    >
      {msg.text}
    </div>
  );
}

export default function ConnectionsClient() {
  const [info, setInfo] = useState<ConnectionsInfo | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [aiProvider, setAiProvider] = useState<"anthropic" | "openai">("anthropic");
  const [models, setModels] = useState<Record<string, string>>({});
  const [judgeMode, setJudgeMode] = useState<JudgeMode>("off");
  const [judgeProvider, setJudgeProvider] = useState<DecisionProvider>("openrouter");
  const [judgeModel, setJudgeModel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Record<string, { ok: boolean; text: string } | null>>({});

  const say = (key: string, ok: boolean, text: string) =>
    setMsgs((m) => ({ ...m, [key]: { ok, text } }));

  const refresh = useCallback(async () => {
    const res = await fetch("/api/connections");
    if (!res.ok) return;
    const json = (await res.json()) as ConnectionsInfo;
    setInfo(json);
    setAiProvider(json.ai.provider);
    const defaults = json.ai.defaults[json.ai.provider] ?? {};
    setModels(
      Object.fromEntries(
        AI_TASKS.map((t) => [t, json.ai.overrides[t] ?? defaults[t]?.model ?? ""]),
      ),
    );
    const judge = json.ai.judge ?? JUDGE_OFF;
    setJudgeMode(judge.mode);
    setJudgeProvider(judge.provider);
    setJudgeModel(judge.model);
  }, []);

  useEffect(() => {
    refresh().catch(() => {});
    const q = new URLSearchParams(window.location.search);
    if (q.get("gmail") === "connected") say("gmail", true, "Google account connected — refresh token saved.");
    if (q.get("gmail") === "error") say("gmail", false, "Google OAuth failed: " + (q.get("msg") ?? "unknown error"));
    if (q.get("slack") === "connected") say("slack", true, "Slack connected.");
    if (q.get("slack") === "error") say("slack", false, "Slack did not connect: " + (q.get("msg") ?? "unknown error"));
  }, [refresh]);

  /** switch the model table when the provider toggles */
  const pickProvider = (p: "anthropic" | "openai") => {
    setAiProvider(p);
    if (!info) return;
    const defaults = info.ai.defaults[p] ?? {};
    setModels(
      Object.fromEntries(
        AI_TASKS.map((t) => [
          t,
          p === info.ai.provider
            ? (info.ai.overrides[t] ?? defaults[t]?.model ?? "")
            : (defaults[t]?.model ?? ""),
        ]),
      ),
    );
  };

  const typedTokens = (keys: string[]) =>
    Object.fromEntries(keys.map((k) => [k, form[k] ?? ""]).filter(([, v]) => v !== ""));

  /** PUT explicit token values; clearKeys are the FORM fields to blank on
   * success (a form field can be named differently from the stored token). */
  const saveTokens = async (
    source: string,
    tokens: Record<string, string>,
    clearKeys: string[],
    extra?: Record<string, unknown>,
  ) => {
    setBusy(source);
    try {
      const nonEmpty = Object.fromEntries(Object.entries(tokens).filter(([, v]) => v !== ""));
      const res = await fetch(`/api/connections/${source}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tokens: nonEmpty, ...(extra ?? {}) }),
      });
      if (!res.ok) {
        // the server says WHY ("that doesn't look like a Linear API key…");
        // a bare HTTP 400 would hide the message that prevents a bad save
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error ?? `HTTP ${res.status}`);
      }
      say(source, true, "Saved.");
      setForm((f) => {
        const next = { ...f };
        clearKeys.forEach((k) => delete next[k]);
        return next;
      });
      await refresh();
    } catch (e) {
      say(source, false, "Save failed: " + (e instanceof Error ? e.message : "error"));
    } finally {
      setBusy(null);
    }
  };

  const save = (source: string, keys: string[], extra?: Record<string, unknown>) =>
    saveTokens(source, typedTokens(keys) as Record<string, string>, keys, extra);

  const test = async (source: string, qs = "") => {
    setBusy(source + ":test" + qs);
    try {
      const res = await fetch(`/api/connections/${source}/test${qs}`, { method: "POST" });
      const json = (await res.json()) as { ok: boolean; detail: string };
      say(source + qs, json.ok, (json.ok ? "✓ " : "✗ ") + json.detail);
    } catch {
      say(source + qs, false, "✗ test request failed");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (source: string) => {
    setBusy(source);
    await fetch(`/api/connections/${source}`, { method: "DELETE" });
    say(source, true, "Disconnected (saved credentials removed).");
    await refresh();
    setBusy(null);
  };

  if (!info) {
    return (
      <div className="pagecard">
        <div className="inlineload"><div className="minispin"></div> Loading connections…</div>
      </div>
    );
  }

  const set = (k: string) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <>
      {/* ---------------- AI provider ---------------- */}
      <div className="pagecard">
        <h2><Dot on={info.ai.available} />AI — digests &amp; drafts</h2>
        <div className="hint">
          Pick the inference provider and paste its API key. Model names per task are editable —
          wrong defaults are one edit away.
        </div>
        <div className="rowline" style={{ marginTop: 14 }}>
          {(["openai", "anthropic"] as const).map((p) => (
            <button
              key={p}
              className={aiProvider === p ? "primary" : ""}
              onClick={() => pickProvider(p)}
            >
              {p === "openai" ? "OpenAI" : "Anthropic"}
            </button>
          ))}
          <span className="hint">active provider: {info.ai.provider}</span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 18px" }}>
          <div>
            <Field label="OpenAI API key" info={info.ai.fields.openaiKey} value={form.openaiKey ?? ""} onChange={set("openaiKey")} />
            <div className="rowline">
              <button className="small" disabled={busy !== null} onClick={() => test("ai", "?provider=openai")}>
                Test OpenAI key
              </button>
            </div>
            <StatusLine msg={msgs["ai?provider=openai"] ?? null} />
          </div>
          <div>
            <Field label="Anthropic API key" info={info.ai.fields.anthropicKey} value={form.anthropicKey ?? ""} onChange={set("anthropicKey")} />
            <div className="rowline">
              <button className="small" disabled={busy !== null} onClick={() => test("ai", "?provider=anthropic")}>
                Test Anthropic key
              </button>
            </div>
            <StatusLine msg={msgs["ai?provider=anthropic"] ?? null} />
          </div>
        </div>

        <h2 style={{ marginTop: 20, fontSize: "0.875rem" }}>Models per task ({aiProvider})</h2>
        <table>
          <tbody>
            {AI_TASKS.map((t) => (
              <tr key={t}>
                <th style={{ width: 150 }}>{t}</th>
                <td>
                  <input
                    type="text"
                    className="conninput"
                    style={{ maxWidth: 320 }}
                    value={models[t] ?? ""}
                    onChange={(e) => setModels((m) => ({ ...m, [t]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2 style={{ marginTop: 22, fontSize: "0.875rem" }}>
          <Dot on={(info.ai.judge ?? JUDGE_OFF).available} />
          Judge — instant triage decisions
        </h2>
        <div className="hint">
          A decision model (TypeSafe System One / Jev) that answers typed questions about each new
          item with calibrated probabilities instead of text. It cannot write a brief or a reply.
          What it can do is judge a whole sweep in one 300ms call for a fraction of a cent, which
          is what sets the band before a brief exists and clears routine mail without spending an
          LLM read.
        </div>
        <div className="rowline" style={{ marginTop: 12 }}>
          {JUDGE_MODES.map((m) => (
            <button
              key={m.mode}
              className={judgeMode === m.mode ? "primary" : ""}
              onClick={() => setJudgeMode(m.mode)}
            >
              {m.label}
            </button>
          ))}
          <span className="hint">saved mode: {(info.ai.judge ?? JUDGE_OFF).mode}</span>
        </div>
        <div className="hint" style={{ marginTop: 6 }}>
          {JUDGE_MODES.find((m) => m.mode === judgeMode)?.hint}
        </div>
        {/* A saved key with the mode left at Off is a dead end that looks like
            a broken feature: the key tests green and nothing ever happens.
            Say it, next to the switch that fixes it. */}
        {(info.ai.fields.openrouterKey?.preview || info.ai.fields.typesafeKey?.preview) &&
        (info.ai.judge ?? JUDGE_OFF).mode === "off" ? (
          <div className="syncwarn" data-testid="judgeoff" style={{ marginTop: 10 }}>
            Key saved, and the judge is still Off — it makes no calls and changes nothing. Pick
            Shadow to start recording what it would do, or On to let it act, then Save AI settings.
          </div>
        ) : null}

        <div className="rowline" style={{ marginTop: 12 }}>
          {(["openrouter", "typesafe"] as const).map((p) => (
            <button
              key={p}
              className={judgeProvider === p ? "primary" : ""}
              onClick={() => {
                setJudgeProvider(p);
                setJudgeModel((info.ai.judge ?? JUDGE_OFF).models[p]?.[0] ?? "");
              }}
            >
              {p === "openrouter" ? "via OpenRouter" : "TypeSafe direct"}
            </button>
          ))}
          <input
            type="text"
            className="conninput"
            data-testid="judge-model"
            style={{ maxWidth: 260 }}
            value={judgeModel}
            onChange={(e) => setJudgeModel(e.target.value)}
            placeholder={(info.ai.judge ?? JUDGE_OFF).models[judgeProvider]?.[0] ?? ""}
          />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 18px" }}>
          <div>
            <Field
              label="OpenRouter API key"
              info={info.ai.fields.openrouterKey}
              value={form.openrouterKey ?? ""}
              onChange={set("openrouterKey")}
            />
            <div className="rowline">
              <button
                className="small"
                disabled={busy !== null}
                onClick={() => test("ai", "?provider=openrouter")}
              >
                Test judge via OpenRouter
              </button>
            </div>
            <StatusLine msg={msgs["ai?provider=openrouter"] ?? null} />
          </div>
          <div>
            <Field
              label="TypeSafe API key (optional fallback)"
              info={info.ai.fields.typesafeKey}
              value={form.typesafeKey ?? ""}
              onChange={set("typesafeKey")}
            />
            <div className="rowline">
              <button
                className="small"
                disabled={busy !== null}
                onClick={() => test("ai", "?provider=typesafe")}
              >
                Test judge direct
              </button>
            </div>
            <StatusLine msg={msgs["ai?provider=typesafe"] ?? null} />
          </div>
        </div>

        <div className="rowline">
          <button
            className="primary"
            disabled={busy !== null}
            onClick={() =>
              save("ai", ["openaiKey", "anthropicKey", "openrouterKey", "typesafeKey"], {
                routing: {
                  provider: aiProvider,
                  models,
                  judge: { mode: judgeMode, provider: judgeProvider, model: judgeModel },
                },
              })
            }
          >
            Save AI settings
          </button>
        </div>
        <StatusLine msg={msgs.ai ?? null} />
      </div>

      {/* ---------------- Linear ---------------- */}
      <div className="pagecard">
        <h2><Dot on={info.sources.linear.connected} failing={!!info.sources.linear.syncError} /><SourceIcon source="linear" size={17} className="connicon" />Linear</h2>
        <SyncFail s={info.sources.linear} />
        <div className="hint">
          Personal API key: Linear → Settings → Security &amp; access → Personal API keys. Feeds
          your notification inbox, your assigned issues and the Triage queue you route.
        </div>
        <Field label="API key" info={info.sources.linear.fields.apiKey} value={form.apiKey ?? ""} onChange={set("apiKey")} />
        <div className="rowline">
          <button className="primary" disabled={busy !== null} onClick={() => save("linear", ["apiKey"])}>Save</button>
          <button disabled={busy !== null} onClick={() => test("linear")}>Test</button>
          <button className="ghost" disabled={busy !== null} onClick={() => disconnect("linear")}>Disconnect</button>
        </div>
        <StatusLine msg={msgs.linear ?? null} />
      </div>

      {/* ---------------- Slack ---------------- */}
      <div className="pagecard">
        <h2><Dot on={info.sources.slack.connected} failing={!!info.sources.slack.syncError} /><SourceIcon source="slack" size={17} className="connicon" />Slack</h2>
        <SyncFail s={info.sources.slack} />
        <SyncWarn s={info.sources.slack} />
        <div className="hint">
          One click — Slack asks you to allow Mission Control to read your mentions and
          DMs and (after your approval) reply and mark conversations read. No token to
          copy, no app to create.
        </div>
        <div className="rowline">
          <a href="/api/connections/slack/authorize">
            <button className="primary" disabled={busy !== null}>
              {info.sources.slack.connected ? "Reconnect Slack ↗" : "Connect Slack ↗"}
            </button>
          </a>
          <button disabled={busy !== null} onClick={() => test("slack")}>Test</button>
          <button className="ghost" disabled={busy !== null} onClick={() => disconnect("slack")}>Disconnect</button>
        </div>
        <details style={{ marginTop: 10 }}>
          <summary className="hint" style={{ cursor: "pointer" }}>Paste a token manually instead</summary>
          <Field label="User token (xoxp-…)" info={info.sources.slack.fields.userToken} value={form.userToken ?? ""} onChange={set("userToken")} />
          <div className="rowline">
            <button disabled={busy !== null} onClick={() => save("slack", ["userToken"])}>Save token</button>
          </div>
        </details>
        <StatusLine msg={msgs.slack ?? null} />
      </div>

      {/* ---------------- Gmail ---------------- */}
      <div className="pagecard">
        <h2><Dot on={info.sources.gmail.connected} failing={!!info.sources.gmail.syncError} /><SourceIcon source="gmail" size={17} className="connicon" />Gmail</h2>
        <SyncFail s={info.sources.gmail} />
        <div className="hint">
          Paste the company OAuth client (Google Cloud → Credentials), save, then click
          &quot;Connect Google account&quot; — the consent flow stores your refresh token
          encrypted. It asks to read, send and mark mail as read, and to read and answer
          calendar events.
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0 18px" }}>
          <div>
            <Field label="OAuth client ID" info={info.sources.gmail.fields.clientId} value={form.clientId ?? ""} onChange={set("clientId")} secret={false} />
          </div>
          <div>
            <Field label="OAuth client secret" info={info.sources.gmail.fields.clientSecret} value={form.clientSecret ?? ""} onChange={set("clientSecret")} />
          </div>
        </div>
        <Field label="Refresh token (filled by the consent flow; manual paste also works)" info={info.sources.gmail.fields.refreshToken} value={form.refreshToken ?? ""} onChange={set("refreshToken")} />
        <div className="rowline">
          <button className="primary" disabled={busy !== null} onClick={() => save("gmail", ["clientId", "clientSecret", "refreshToken"])}>Save</button>
          <a href="/api/connections/gmail/authorize">
            <button disabled={busy !== null}>Connect Google account ↗</button>
          </a>
          <button disabled={busy !== null} onClick={() => test("gmail")}>Test</button>
          <button className="ghost" disabled={busy !== null} onClick={() => disconnect("gmail")}>Disconnect</button>
        </div>
        <StatusLine msg={msgs.gmail ?? null} />
      </div>

      <div className="pagecard">
        <div className="hint">
          Secrets are encrypted at rest (AES-256-GCM, key = TOKEN_ENCRYPTION_KEY) and never sent
          back to the browser — only masked previews. Env vars still work as fallback; values
          saved here take precedence. After connecting, press <b>Sync</b> on the feed.
        </div>
      </div>
    </>
  );
}
