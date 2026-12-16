import { allowedEmailDomain, getInstanceConfig, onAllowedDomain } from "@mission-control/config";
import { auth } from "@/auth";
import { unauthorized } from "@/lib/http";
import { ensureMembership, getDb, type Membership, type WorkspaceRole } from "@mission-control/db";

/** Team access: the instance owner plus anyone on the allowed email
 * domain (multi-user). Also enforced at sign-in (auth.ts). */
export function isAllowedEmail(email: string): boolean {
  return email.toLowerCase() === getInstanceConfig().owner.email.toLowerCase() || onAllowedDomain(email);
}

/** People from outside the domain who were let in by name. Their first request
 * accepts the invitation and makes them a member; removing the member ends
 * their access on the next one. */
async function isGuest(email: string): Promise<boolean> {
  return !!(await ensureMembership(getDb(), email, instanceIdentity()));
}

/** The instance owner, and only them. `isAllowedEmail` is sign-in scope (it
 * passes every address on the company domain), so it can never be the gate for
 * anything that changes how triage works or wipes state. */
export function isOwnerEmail(email: string): boolean {
  return email.trim().toLowerCase() === getInstanceConfig().owner.email.toLowerCase();
}

/** Every API route checks the session server-side.
 * Returns the signed-in user's id (email) or throws a 401 Response. */
export async function requireSession(): Promise<string> {
  const session = await auth();
  const email = session?.user?.email;
  if (!email || !(isAllowedEmail(email) || (await isGuest(email)))) {
    throw unauthorized();
  }
  return email.toLowerCase();
}

/** Route-handler wrapper: converts thrown Responses into returns. */
export async function withSession<T>(
  fn: (userId: string) => Promise<T>,
): Promise<T | Response> {
  try {
    const userId = await requireSession();
    return await fn(userId);
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

/* ---------- workspaces ---------- */


export interface WorkspaceSession {
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
  membership: Membership;
}

/** The instance's identity: the seed for the first workspace and the admin of
 * last resort. */
export function instanceIdentity() {
  const cfg = getInstanceConfig();
  return {
    ownerEmail: cfg.owner.email,
    companyName: cfg.owner.company,
    domain: allowedEmailDomain(),
  };
}

/** The signed-in person's workspace, created on first use for anyone the
 * sign-in gate already let through. A person with no workspace is a person
 * the gate should not have admitted; they get a 403, not a crash. */
export async function requireWorkspace(): Promise<WorkspaceSession> {
  const userId = await requireSession();
  const membership = await ensureMembership(getDb(), userId, instanceIdentity());
  if (!membership) {
    throw Response.json({ error: "You are not a member of any workspace." }, { status: 403 });
  }
  return { userId, workspaceId: membership.workspace.id, role: membership.role, membership };
}

/** Admin of the workspace. The instance owner always counts as one, whatever
 * their role says, so the instance cannot be locked out of its settings. */
export function isWorkspaceAdmin(ws: WorkspaceSession): boolean {
  return ws.role === "admin" || isOwnerEmail(ws.userId);
}

export async function requireWorkspaceAdmin(): Promise<WorkspaceSession> {
  const ws = await requireWorkspace();
  if (!isWorkspaceAdmin(ws)) {
    throw Response.json({ error: "Only a workspace admin can do this." }, { status: 403 });
  }
  return ws;
}

export async function withWorkspace<T>(
  fn: (ws: WorkspaceSession) => Promise<T>,
): Promise<T | Response> {
  try {
    return await fn(await requireWorkspace());
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}

export async function withWorkspaceAdmin<T>(
  fn: (ws: WorkspaceSession) => Promise<T>,
): Promise<T | Response> {
  try {
    return await fn(await requireWorkspaceAdmin());
  } catch (e) {
    if (e instanceof Response) return e;
    throw e;
  }
}
