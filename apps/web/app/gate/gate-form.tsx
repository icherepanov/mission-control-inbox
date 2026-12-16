"use client";

import { useState } from "react";

export default function GateForm() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/gate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        window.location.href = "/";
      } else {
        setError("Wrong password");
        setBusy(false);
      }
    } catch {
      setError("Something went wrong");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <input
        type="password"
        className="conninput"
        placeholder="Access password"
        value={password}
        autoFocus
        onChange={(e) => setPassword(e.target.value)}
      />
      {error && (
        <div style={{ color: "var(--p0)", fontSize: "0.8125rem", fontWeight: "var(--fw-semibold)" }}>{error}</div>
      )}
      <button className="primary" type="submit" disabled={busy || !password}>
        {busy ? "Checking…" : "Continue"}
      </button>
    </form>
  );
}
