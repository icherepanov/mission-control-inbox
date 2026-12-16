/* ============================================================
 * Workspaces, memberships, invitations.
 *
 * The instance's own company becomes workspace #1 the first time
 * anyone signs in: everyone on its email domain joins it on their
 * first request, and the instance owner is its first admin. People
 * from outside the domain join by invitation. Data tables are keyed
 * by user_id (an email).
 *
 * One workspace per person for now. The membership lookup is the
 * question every request asks, so it is one indexed read.
 * ============================================================ */

import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import type { Db } from "./client";
import * as t from "./schema";

export type WorkspaceRole = "admin" | "member";

export interface Workspace {
  id: string;
  name: string;
  domain: string | null;
  plan: string;
  settings: Record<string, unknown>;
  createdBy: string;
  createdAt: number;
}

export interface Membership {
  workspace: Workspace;
  userId: string;
  role: WorkspaceRole;
}

export interface Member {
  userId: string;
  role: WorkspaceRole;
  name: string | null;
  joinedAt: number;
}

export interface Invitation {
  id: number;
  email: string;
  role: WorkspaceRole;
  token: string;
  invitedBy: string;
  expiresAt: number;
  createdAt: number;
}

/** Who an instance belongs to: the seed for workspace #1. */
export interface InstanceIdentity {
  ownerEmail: string;
  companyName: string;
  /** the domain whose addresses may join by signing in; "" = invitation only
   * (an owner on a public mailbox provider) */
  domain: string;
}

const INVITE_TTL_MS = 14 * 24 * 36e5;

/** Short, URL-safe, unguessable enough for an id that is never a secret. */
export function newWorkspaceId(): string {
  return randomBytes(6).toString("base64url").replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() ||
    randomBytes(4).toString("hex");
}

export const emailDomain = (email: string): string =>
  email.toLowerCase().split("@")[1] ?? "";

const asRole = (raw: string): WorkspaceRole => (raw === "admin" ? "admin" : "member");

function rowToWorkspace(row: typeof t.workspaces.$inferSelect): Workspace {
  return {
    id: row.id,
    name: row.name,
    domain: row.domain,
    plan: row.plan,
    settings: row.settings,
    createdBy: row.createdBy,
    createdAt: row.createdAt.getTime(),
  };
}

export async function getWorkspaceByDomain(db: Db, domain: string): Promise<Workspace | null> {
  const rows = await db
    .select()
    .from(t.workspaces)
    .where(eq(t.workspaces.domain, domain.toLowerCase()))
    .limit(1);
  return rows[0] ? rowToWorkspace(rows[0]) : null;
}

export async function createWorkspace(
  db: Db,
  input: { name: string; domain?: string | null; createdBy: string; plan?: string },
): Promise<Workspace> {
  const id = newWorkspaceId();
  const [row] = await db
    .insert(t.workspaces)
    .values({
      id,
      name: input.name,
      domain: input.domain?.toLowerCase() ?? null,
      plan: input.plan ?? "free",
      createdBy: input.createdBy.toLowerCase(),
    })
    .returning();
  await db
    .insert(t.memberships)
    .values({ workspaceId: id, userId: input.createdBy.toLowerCase(), role: "admin" })
    .onConflictDoNothing();
  return rowToWorkspace(row);
}

/** The person's membership, or null. One workspace per person;
 * the oldest membership wins if there is ever more than one. */
export async function getMembership(db: Db, userId: string): Promise<Membership | null> {
  const rows = await db
    .select({ m: t.memberships, w: t.workspaces })
    .from(t.memberships)
    .innerJoin(t.workspaces, eq(t.workspaces.id, t.memberships.workspaceId))
    .where(eq(t.memberships.userId, userId.toLowerCase()))
    .orderBy(asc(t.memberships.createdAt))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return { workspace: rowToWorkspace(row.w), userId: row.m.userId, role: asRole(row.m.role) };
}

/** A live invitation for this address, if any — the sign-in gate asks this
 * for addresses outside every claimed domain. */
export async function pendingInvitationFor(
  db: Db,
  email: string,
): Promise<(Invitation & { workspaceId: string }) | null> {
  const rows = await db
    .select()
    .from(t.invitations)
    .where(
      and(
        eq(t.invitations.email, email.toLowerCase()),
        isNull(t.invitations.acceptedAt),
        gt(t.invitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(t.invitations.createdAt))
    .limit(1);
  const row = rows[0];
  return row ? { ...rowToInvitation(row), workspaceId: row.workspaceId } : null;
}

/**
 * The membership a signed-in person has, creating it when this is their
 * first request since workspaces existed. Idempotent; called on every
 * request that needs a workspace, and cheap on the common path (one read).
 *
 * Order of claims: an existing membership; a live invitation (accepted here,
 * whatever the address's domain); a workspace that has claimed the address's
 * domain; the instance's own domain, which creates workspace #1 on first use
 * with the instance owner as admin. Anything else is not a member of
 * anything and the caller decides what that means (today: sign-in already
 * refused them).
 */
export async function ensureMembership(
  db: Db,
  userId: string,
  instance: InstanceIdentity,
): Promise<Membership | null> {
  const email = userId.toLowerCase();
  const existing = await getMembership(db, email);
  if (existing) return existing;

  const invite = await pendingInvitationFor(db, email);
  if (invite) {
    await db
      .insert(t.memberships)
      .values({
        workspaceId: invite.workspaceId,
        userId: email,
        role: invite.role,
        invitedBy: invite.invitedBy,
      })
      .onConflictDoNothing();
    await db
      .update(t.invitations)
      .set({ acceptedAt: new Date() })
      .where(eq(t.invitations.id, invite.id));
    return getMembership(db, email);
  }

  const domain = emailDomain(email);
  let byDomain = domain ? await getWorkspaceByDomain(db, domain) : null;
  const instanceDomain = instance.domain.toLowerCase();
  const isOwner = email === instance.ownerEmail.toLowerCase();
  if (!byDomain && ((instanceDomain && domain === instanceDomain) || isOwner)) {
    // workspace #1: the company already living on this instance. Created by
    // whoever signs in first, owned by the instance owner regardless.
    byDomain =
      (instanceDomain ? await getWorkspaceByDomain(db, instanceDomain) : null) ??
      (await createWorkspace(db, {
        name: instance.companyName,
        domain: instanceDomain || null,
        createdBy: instance.ownerEmail,
      }));
  }
  if (!byDomain) return null;

  await db
    .insert(t.memberships)
    .values({ workspaceId: byDomain.id, userId: email, role: isOwner ? "admin" : "member" })
    .onConflictDoNothing();
  return getMembership(db, email);
}

export async function listMembers(db: Db, workspaceId: string): Promise<Member[]> {
  const rows = await db
    .select({ m: t.memberships, name: t.userProfiles.name })
    .from(t.memberships)
    .leftJoin(t.userProfiles, eq(t.userProfiles.userId, t.memberships.userId))
    .where(eq(t.memberships.workspaceId, workspaceId))
    .orderBy(asc(t.memberships.createdAt));
  return rows.map((r) => ({
    userId: r.m.userId,
    role: asRole(r.m.role),
    name: r.name ?? null,
    joinedAt: r.m.createdAt.getTime(),
  }));
}

/** Change a member's role. Refuses to leave a workspace with no admin: a
 * workspace nobody can administer can only be fixed in the database. */
export async function setMemberRole(
  db: Db,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const members = await listMembers(db, workspaceId);
  const target = members.find((m) => m.userId === userId.toLowerCase());
  if (!target) return { ok: false, error: "Not a member of this workspace." };
  if (target.role === "admin" && role !== "admin") {
    const admins = members.filter((m) => m.role === "admin").length;
    if (admins <= 1) return { ok: false, error: "A workspace needs at least one admin." };
  }
  await db
    .update(t.memberships)
    .set({ role })
    .where(and(eq(t.memberships.workspaceId, workspaceId), eq(t.memberships.userId, userId.toLowerCase())));
  return { ok: true };
}

export async function removeMember(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const members = await listMembers(db, workspaceId);
  const target = members.find((m) => m.userId === userId.toLowerCase());
  if (!target) return { ok: false, error: "Not a member of this workspace." };
  if (target.role === "admin" && members.filter((m) => m.role === "admin").length <= 1) {
    return { ok: false, error: "A workspace needs at least one admin." };
  }
  await db
    .delete(t.memberships)
    .where(and(eq(t.memberships.workspaceId, workspaceId), eq(t.memberships.userId, userId.toLowerCase())));
  return { ok: true };
}

function rowToInvitation(row: typeof t.invitations.$inferSelect): Invitation {
  return {
    id: row.id,
    email: row.email,
    role: asRole(row.role),
    token: row.token,
    invitedBy: row.invitedBy,
    expiresAt: row.expiresAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}

/** Invite an address. One live invitation per address per workspace: a
 * second invite replaces the first, so a resent link is the only valid one. */
export async function createInvitation(
  db: Db,
  input: { workspaceId: string; email: string; role: WorkspaceRole; invitedBy: string },
): Promise<Invitation> {
  const email = input.email.toLowerCase();
  await db
    .delete(t.invitations)
    .where(
      and(
        eq(t.invitations.workspaceId, input.workspaceId),
        eq(t.invitations.email, email),
        isNull(t.invitations.acceptedAt),
      ),
    );
  const [row] = await db
    .insert(t.invitations)
    .values({
      workspaceId: input.workspaceId,
      email,
      role: input.role,
      token: randomBytes(24).toString("base64url"),
      invitedBy: input.invitedBy.toLowerCase(),
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    })
    .returning();
  return rowToInvitation(row);
}

export async function listInvitations(db: Db, workspaceId: string): Promise<Invitation[]> {
  const rows = await db
    .select()
    .from(t.invitations)
    .where(
      and(
        eq(t.invitations.workspaceId, workspaceId),
        isNull(t.invitations.acceptedAt),
        gt(t.invitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(t.invitations.createdAt));
  return rows.map(rowToInvitation);
}

export async function revokeInvitation(db: Db, workspaceId: string, id: number): Promise<void> {
  await db
    .delete(t.invitations)
    .where(and(eq(t.invitations.workspaceId, workspaceId), eq(t.invitations.id, id)));
}
