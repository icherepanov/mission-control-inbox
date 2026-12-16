interface Rule {
  rule: string;
  label: string;
  n: number;
  accepted: number;
  rate: number | null;
  reasons: { reason: string; n: number }[];
}

/** How often each rule's plan is accepted, and the reasons given when it is
 * not. Read-only: there is nothing to switch here. */
export default function AssistantClient({
  rules,
  week,
}: {
  rules: Rule[];
  week: {
    cleared: { email: number; linear: number; total: number };
    reviewed: number;
    accept: number;
    edit: number;
    reject: number;
    autoShare: number;
  };
}) {
  const agreed = week.reviewed ? Math.round((100 * week.accept) / week.reviewed) : null;
  return (
    <>
      <div className="pagecard" data-testid="assistant-week">
        <h2>This week</h2>
        <div className="as-week">
          <div>
            <b>{Math.round(week.autoShare * 100)}%</b>
            <span>handled without you</span>
          </div>
          <div>
            <b>{week.cleared.total}</b>
            <span>closed by itself</span>
          </div>
          <div>
            <b>{week.reviewed}</b>
            <span>proposals you reviewed</span>
          </div>
          <div>
            <b>{agreed === null ? "—" : `${agreed}%`}</b>
            <span>taken as proposed</span>
          </div>
        </div>
        <div className="hint" data-testid="assistant-cleared">
          Closed by itself, last 7 days: {week.cleared.email} emails and {week.cleared.linear} Linear notifications cleared on
          sync.
        </div>
        <div className="hint">
          Every answer you give in the inbox lands here: agree, no, done. Nothing a rule plans happens until you press D.
        </div>
      </div>

      <div className="pagecard">
        <h2>Rules</h2>
        {rules.length === 0 ? (
          <div className="hint" data-testid="assistant-empty">
            No reviews yet. Agree with or correct a few proposals in the inbox, and each rule starts counting here.
          </div>
        ) : (
          <table className="as-rules" data-testid="assistant-rules">
            <thead>
              <tr>
                <th>Rule</th>
                <th>You took it</th>
                <th>Why not, most often</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.rule}>
                  <td>
                    {r.label}
                    <div className="hint as-id">{r.rule}</div>
                  </td>
                  <td>
                    <div className="as-rate">
                      <span className="ib-bar">
                        <i style={{ width: `${r.n ? Math.round((100 * r.accepted) / r.n) : 0}%` }} />
                      </span>
                      {r.accepted}/{r.n}
                    </div>
                  </td>
                  <td className="hint">{r.reasons.length ? r.reasons.map((x) => `${x.reason} (${x.n})`).join(", ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="pagecard">
        <h2>What it knows about you</h2>
        <div className="as-links">
          <a href="/tuning">What matters to me<span>people, projects, channels, what can wait, inbox auto-clear, triage grooming</span></a>
          <a href="/connections">Connections<span>Slack, Linear, Gmail, the AI keys</span></a>
        </div>
      </div>
    </>
  );
}
