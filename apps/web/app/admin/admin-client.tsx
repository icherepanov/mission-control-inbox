"use client";

import { useCallback, useEffect, useState } from "react";

/* ============================================================
 * Workspace admin. Members with roles, invitations
 * as links the admin hands over themselves — nothing is emailed from
 * here. Plan and entitlements show but do not change yet: billing is
 * modeled first and charged last.
 * ============================================================ */

type Role = "admin" | "member";

interface Info {
  workspace: { id: string; name: string; domain: string | null; plan: string };
  me: { userId: string; role: Role; admin: boolean };
  members?: { userId: string; role: Role; name: string | null; joinedAt: number }[];
  invitations?: {
    id: number;
    email: string;
    role: Role;
    link: string;
    invitedBy: string;
    expiresAt: number;
  }[];
}

export default function AdminClient() {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [busy, setBusy] = useState(false);
  const [lastLink, setLastLink] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await fetch("/api/workspace");
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? `HTTP ${res.status}`);
      return;
    }
    setInfo((await res.json()) as Info);
  }, []);

  useEffect(() => {
    refresh().catch(() => setError("Could not load the workspace."));
  }, [refresh]);

  const call = async (url: string, method: string, body: unknown): Promise<Response> => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(j.error ?? `HTTP ${res.status}`);
      }
      await refresh();
      return res;
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="pagecard"><div className="syncfail">{error}</div></div>;
  if (!info) return <div className="pagecard"><div className="hint">Loading…</div></div>;

  const link = (invite: string) =>
    invite.startsWith("http") ? invite : `${window.location.origin}${invite}`;

  return (
    <>
      <div className="pagecard">
        <h2>{info.workspace.name}</h2>
        <div className="hint">
          {info.workspace.domain
            ? `Anyone signing in with an @${info.workspace.domain} address joins as a member.`
            : "Invite-only: nobody joins without a link."}
          {" "}You are{" "}
          <strong>{info.me.role}</strong>.
        </div>
      </div>

      {!info.me.admin ? (
        <div className="pagecard">
          <div className="hint" data-testid="admin-denied">
            Members, roles and invitations are managed by a workspace admin. Ask one of them if
            you need a change.
          </div>
        </div>
      ) : (
        <>
          <div className="pagecard">
            <h2>Members</h2>
            <table data-testid="members">
              <tbody>
                {(info.members ?? []).map((m) => (
                  <tr key={m.userId}>
                    <th className="ws-who">
                      {m.name ?? m.userId.split("@")[0]}
                      <div className="hint" style={{ fontWeight: 400 }}>{m.userId}</div>
                    </th>
                    <td>
                      <select
                        className="conninput ws-role"
                        value={m.role}
                        disabled={busy || m.userId === info.me.userId}
                        onChange={(e) =>
                          call("/api/workspace/members", "PUT", {
                            userId: m.userId,
                            role: e.target.value as Role,
                          })
                        }
                      >
                        <option value="admin">admin</option>
                        <option value="member">member</option>
                      </select>
                    </td>
                    <td>
                      {m.userId !== info.me.userId && (
                        <button
                          className="small"
                          disabled={busy}
                          onClick={() => {
                            if (confirm(`Remove ${m.userId} from the workspace?`)) {
                              void call("/api/workspace/members", "DELETE", { userId: m.userId });
                            }
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {notice && <div className="syncfail" style={{ marginTop: 10 }}>{notice}</div>}
          </div>

          <div className="pagecard">
            <h2>Invite</h2>
            <div className="hint">
              Creates a link that signs the address into this workspace. You send it; nothing is
              emailed from here. Links last 14 days.
            </div>
            <div className="rowline" style={{ marginTop: 10 }}>
              <input
                type="email"
                className="conninput"
                style={{ maxWidth: 320 }}
                placeholder="name@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                data-testid="invite-email"
              />
              <select
                className="conninput"
                style={{ maxWidth: 140 }}
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                <option value="member">member</option>
                <option value="admin">admin</option>
              </select>
              <button
                className="primary"
                disabled={busy || !email.includes("@")}
                onClick={async () => {
                  const res = await call("/api/workspace/invitations", "POST", { email, role });
                  if (res.ok) {
                    const j = (await res.json()) as { link: string };
                    setLastLink(link(j.link));
                    setEmail("");
                  }
                }}
              >
                Create invite link
              </button>
            </div>
            {lastLink && (
              <div className="rowline" style={{ marginTop: 10 }} data-testid="invite-link">
                <code style={{ fontSize: "0.75rem", wordBreak: "break-all" }}>{lastLink}</code>
                <button
                  className="small"
                  onClick={() => navigator.clipboard?.writeText(lastLink).catch(() => {})}
                >
                  Copy
                </button>
              </div>
            )}
            {(info.invitations ?? []).length > 0 && (
              <>
                <h2 style={{ marginTop: 18, fontSize: "0.875rem" }}>Open invitations</h2>
                <table data-testid="invitations">
                  <tbody>
                    {info.invitations!.map((i) => (
                      <tr key={i.id}>
                        <th className="ws-who">{i.email}</th>
                        <td>{i.role}</td>
                        <td className="hint">
                          expires {new Date(i.expiresAt).toLocaleDateString()}
                        </td>
                        <td>
                          <button
                            className="small"
                            onClick={() => navigator.clipboard?.writeText(link(i.link)).catch(() => {})}
                          >
                            Copy link
                          </button>{" "}
                          <button
                            className="small"
                            disabled={busy}
                            onClick={() => call("/api/workspace/invitations", "DELETE", { id: i.id })}
                          >
                            Revoke
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
