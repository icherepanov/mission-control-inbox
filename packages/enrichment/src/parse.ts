/* ============================================================
 * Tolerant digest-reply parsing.
 * Models sometimes fence, wrap in prose, or emit broken JSON;
 * we recover what we can and never throw.
 * ============================================================ */

/**
 * Extract a JSON array of objects from a raw model reply.
 * Strategy: strip markdown fences, take first "[" to last "]",
 * JSON.parse; on failure fall back to extracting individual
 * {...} objects; return [] if hopeless.
 */
export function parseDigestArray(raw: string): unknown[] {
  const cleaned = String(raw ?? "")
    .replace(/```[a-zA-Z]*\r?\n?/g, "")
    .replace(/```/g, "")
    .trim();
  if (!cleaned) return [];

  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try {
      const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* fall through to line-by-line recovery */
    }
  }

  // Recovery: pull out flat {...} objects individually (digest
  // objects contain no nested braces).
  const out: unknown[] = [];
  const objectRe = /\{[^{}]*\}/g;
  let match: RegExpExecArray | null;
  while ((match = objectRe.exec(cleaned)) !== null) {
    try {
      out.push(JSON.parse(match[0]));
    } catch {
      /* skip unparseable fragment */
    }
  }
  return out;
}

/** Parse a single JSON object out of a model reply (tolerates fences and
 * surrounding prose). Shared by the learning, tuning and routing interpreters. */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const t = String(raw ?? "")
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const parsed = JSON.parse(t.slice(a, b + 1));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
