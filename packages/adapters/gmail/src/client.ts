import { gmail } from "@googleapis/gmail";
import { googleAuth } from "./google-auth";
import type { gmail_v1 } from "@googleapis/gmail";
import type { AdapterContext } from "@mission-control/core";
import { AdapterAuthError } from "./errors";

/* ============================================================
 * Minimal Gmail client surface the adapter depends on.
 * The real `google.gmail("v1")` client satisfies this interface;
 * contract tests inject a fake so nothing hits the network.
 * ============================================================ */

/** Per-request deadline for every Gmail call (see createOAuthGmailClient). */
const REQUEST_TIMEOUT_MS = 20_000;

export interface GmailClient {
  users: {
    getProfile(params: { userId: string }): Promise<{ data: gmail_v1.Schema$Profile }>;
    threads: {
      list(params: {
        userId: string;
        q?: string;
        maxResults?: number;
        pageToken?: string;
      }): Promise<{ data: gmail_v1.Schema$ListThreadsResponse }>;
      get(params: {
        userId: string;
        id: string;
        format?: string;
        metadataHeaders?: string[];
      }): Promise<{ data: gmail_v1.Schema$Thread }>;
      /** optional: outbound done→read sync (gmail.modify scope) */
      modify?(params: {
        userId: string;
        id: string;
        requestBody: { removeLabelIds?: string[]; addLabelIds?: string[] };
      }): Promise<{ data: gmail_v1.Schema$Thread }>;
    };
    history: {
      list(params: {
        userId: string;
        startHistoryId?: string;
        historyTypes?: string[];
        maxResults?: number;
        pageToken?: string;
      }): Promise<{ data: gmail_v1.Schema$ListHistoryResponse }>;
    };
    /** optional: sending approved replies (gmail.send scope) */
    messages?: {
      send(params: {
        userId: string;
        requestBody: { raw: string; threadId?: string };
      }): Promise<{ data: gmail_v1.Schema$Message }>;
      /** optional: pulling the invite.ics out of a meeting invitation when
       * Gmail ships the part by reference instead of inline */
      attachments?: {
        get(params: {
          userId: string;
          messageId: string;
          id: string;
        }): Promise<{ data: gmail_v1.Schema$MessagePartBody }>;
      };
    };
  };
}

/** Build the real OAuth2-authed gmail client from ctx.credentials
 * { clientId, clientSecret, refreshToken, accessToken? }.
 * Throws AdapterAuthError when credentials are missing. */
export function createOAuthGmailClient(ctx: AdapterContext): GmailClient {
  const { clientId, clientSecret, refreshToken, accessToken } = ctx.credentials;
  if (!clientId || !clientSecret) {
    throw new AdapterAuthError("gmail credentials missing: clientId/clientSecret required");
  }
  if (!refreshToken && !accessToken) {
    throw new AdapterAuthError("gmail credentials missing: refreshToken or accessToken required");
  }
  const auth = googleAuth({ clientId, clientSecret, refreshToken, accessToken });
  // Per-request deadline. A sweep issues up to ~200 thread fetches inside a
  // 300s cron; without a timeout a single hung connection would use up the
  // whole invocation, and every user in the same fan-out would lose a sweep.
  return gmail({ version: "v1", auth, timeout: REQUEST_TIMEOUT_MS });
}
