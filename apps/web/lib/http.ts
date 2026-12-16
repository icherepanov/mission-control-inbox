import type { ZodError } from "zod";

/* ============================================================
 * Uniform API error responses. Every route answers with the same
 * shape — `{ error: string }` — because the client renders `error`
 * straight into a toast (Stage.tsx). A raw ZodError blob
 * ("[{\"code\":\"invalid_type\",\"expected\":\"string\",…}]") belongs
 * in the server log, not in the UI.
 * ============================================================ */

export interface ApiError {
  error: string;
}

export function jsonError(message: string, status: number): Response {
  return Response.json({ error: message } satisfies ApiError, { status });
}

/** 400 for a body that failed schema validation. Logs the field-level detail
 * server-side and tells the user which fields were wrong, without the blob. */
export function invalidBody(err: ZodError, where?: string): Response {
  const fields = [
    ...new Set(err.issues.map((i) => i.path.join(".")).filter(Boolean)),
  ].slice(0, 6);
  console.warn(
    `[api] invalid body${where ? ` (${where})` : ""}:`,
    JSON.stringify(err.issues.slice(0, 10)),
  );
  return jsonError(
    fields.length
      ? `Invalid request: check ${fields.join(", ")}.`
      : "Invalid request body.",
    400,
  );
}

export function notFound(what = "Not found"): Response {
  return jsonError(what, 404);
}

export function unauthorized(): Response {
  return jsonError("unauthorized", 401);
}

/** 500 for an unexpected server-side failure. The message is logged in full;
 * the client gets one sentence it can show.
 *
 * A thrown Response is NOT a failure: it is a guard answering on purpose
 * (requireAiGateway's 503 "AI unavailable", requireConnectedSource's 400).
 * It passes through untouched: a route that wraps a guard in its own
 * try/catch must not turn that 503 into this 500, or the client never sees
 * `unavailable: true`. */
export function serverError(e: unknown, where: string): Response {
  if (e instanceof Response) return e;
  console.error(`[api] ${where} failed:`, e instanceof Error ? e.stack ?? e.message : e);
  return jsonError("Something went wrong on our side. Try again.", 500);
}

/** `await req.json()` THROWS on a malformed or absent body, and withSession
 * only converts thrown Responses, so a truncated POST would answer 500.
 * Returns undefined, which every zod schema rejects, so the route's own
 * validation produces the 400. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}
