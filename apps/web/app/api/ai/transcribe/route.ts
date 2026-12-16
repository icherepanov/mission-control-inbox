import { getAiSetup } from "@/lib/ai";
import { services } from "@/lib/services";
import { withSession } from "@/lib/session";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/** Speech-to-text for the mic buttons (the tuning interview, "Not right?"
 * on the Assistant page). Takes the recorded audio
 * blob and runs it through OpenAI transcription using the owner's OpenAI
 * key (resolved from the encrypted connections / env). */
export async function POST(req: Request) {
  return withSession(async (userId) => {
    const { db } = services();
    const ai = await getAiSetup(db, userId);
    const key = ai.keys.openai;
    if (!key) {
      return Response.json(
        { error: "OpenAI key required for voice — add it on Connections" },
        { status: 400 },
      );
    }
    const inForm = await req.formData();
    const audio = inForm.get("audio");
    if (!(audio instanceof Blob)) {
      return Response.json({ error: "no audio" }, { status: 400 });
    }

    const form = new FormData();
    form.append("file", audio, "command.webm");
    form.append("model", "gpt-4o-transcribe");
    form.append("response_format", "json");

    try {
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: form,
        signal: AbortSignal.timeout(55_000),
      });
      const json = (await res.json()) as { text?: string; error?: { message?: string } };
      if (!res.ok || !json.text) {
        /* The provider's own message stays in the log: OpenAI's 401 text
         * quotes the key back ("Incorrect API key provided: sk-…"). The
         * person gets what they can act on. */
        console.warn(`[transcribe] OpenAI ${res.status}:`, json.error?.message ?? "(no message)");
        const said =
          res.status === 401
            ? "Transcription key rejected — check the OpenAI key on Connections"
            : res.status === 429
              ? "Transcription is rate-limited right now — try again in a minute"
              : res.ok
                ? "Nothing was heard — try again"
                : "Transcription failed — try again";
        return Response.json({ error: said }, { status: 502 });
      }
      return Response.json({ text: json.text.trim() });
    } catch (e) {
      console.warn("[transcribe] request failed:", e instanceof Error ? e.message : e);
      return Response.json({ error: "Transcription failed — try again" }, { status: 502 });
    }
  });
}
