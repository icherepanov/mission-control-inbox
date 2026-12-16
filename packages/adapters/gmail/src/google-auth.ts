import { auth as googleAuthLibrary } from "@googleapis/gmail";

type OAuth2Client = InstanceType<typeof googleAuthLibrary.OAuth2>;

/* One OAuth2 client per Google connection, kept for the life of the server
 * instance. A client caches its access token and refreshes it only when it
 * expires; a fresh one for every Gmail or Calendar call would pay a token
 * request first, every time: on the calendar widget's minute poll, every live
 * Gmail tick and every opened email. */
const clients = new Map<string, OAuth2Client>();
const MAX_CLIENTS = 50;

export function googleAuth(creds: {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  accessToken?: string;
}): OAuth2Client {
  const { clientId, clientSecret, refreshToken, accessToken } = creds;
  // a bare access token has nothing to refresh with: never shared
  const key = refreshToken ? `${clientId}\u0000${refreshToken}` : null;
  const cached = key ? clients.get(key) : undefined;
  if (cached) return cached;
  const auth = new googleAuthLibrary.OAuth2(clientId, clientSecret);
  auth.setCredentials({
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
    ...(accessToken ? { access_token: accessToken } : {}),
  });
  if (key) {
    if (clients.size >= MAX_CLIENTS) clients.delete(clients.keys().next().value as string);
    clients.set(key, auth);
  }
  return auth;
}
