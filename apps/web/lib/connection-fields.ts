/** Per-source known credential fields (GET display + PUT whitelist). */
export const SOURCE_FIELDS: Record<string, string[]> = {
  gmail: ["clientId", "clientSecret", "refreshToken"],
  slack: ["userToken"],
  linear: ["apiKey"],
  // openrouterKey / typesafeKey reach the decision model (System One), which
  // is not a chat provider and has its own client
  ai: ["openaiKey", "anthropicKey", "openrouterKey", "typesafeKey"],
};
