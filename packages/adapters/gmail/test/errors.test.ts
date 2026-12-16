import { describe, expect, it } from "vitest";
import { classifyGoogleFailure } from "../src/errors";

/* A disabled API and a missing scope both answer 403. Telling someone to
 * "reconnect Google" when the Calendar API was never switched on in the Cloud
 * project sends them round a loop that cannot fix anything. The wording below
 * is Google's; the project number is made up. */
const API_DISABLED =
  "Google Calendar API has not been used in project 123456789012 before or it is disabled. " +
  "Enable it by visiting https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=123456789012 then retry. " +
  "If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.";

describe("classifyGoogleFailure", () => {
  it("separates a disabled API from a missing scope", () => {
    const disabled = classifyGoogleFailure(Object.assign(new Error(API_DISABLED), { code: 403 }));
    expect(disabled.apiDisabled).toBe(true);
    expect(disabled.needsReconnect).toBeUndefined();
    expect(disabled.enableUrl).toBe(
      "https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=123456789012",
    );

    const scope = classifyGoogleFailure(
      Object.assign(new Error("Request had insufficient authentication scopes."), { code: 403 }),
    );
    expect(scope).toMatchObject({ needsReconnect: true });
    expect(scope.apiDisabled).toBeUndefined();
  });

  it("treats a revoked grant as reconnect", () => {
    expect(classifyGoogleFailure(new Error("invalid_grant: Token has been expired or revoked."))
      .needsReconnect).toBe(true);
  });

  it("leaves an ordinary failure alone so it still surfaces as an error", () => {
    const other = classifyGoogleFailure(Object.assign(new Error("backendError"), { code: 500 }));
    expect(other.needsReconnect).toBeUndefined();
    expect(other.apiDisabled).toBeUndefined();
    expect(other.message).toBe("backendError");
  });
});
