/* Workspaces against a real Postgres: the claims order in ensureMembership,
 * the last-admin guard, and invitations as the only way in from outside a
 * claimed domain. Skipped when no database is reachable. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, like } from "drizzle-orm";
import { getDb, type Db } from "../src/client";
import * as t from "../src/schema";
import {
  createInvitation,
  createWorkspace,
  ensureMembership,
  getMembership,
  listInvitations,
  listMembers,
  pendingInvitationFor,
  removeMember,
  setMemberRole,
} from "../src/workspaces";

const RUN = `${Date.now()}-${process.pid}`;
const DOMAIN = `ws-${RUN}.test`;
const OWNER = `owner@${DOMAIN}`;
const MATE = `mate@${DOMAIN}`;
const OUTSIDER = `guest@elsewhere-${RUN}.test`;
const instance = { ownerEmail: OWNER, companyName: `Co ${RUN}`, domain: DOMAIN };

let db: Db;
let reachable = false;

beforeAll(async () => {
  db = getDb();
  try {
    await db.select().from(t.workspaces).limit(1);
    reachable = true;
  } catch {
    reachable = false;
  }
});

afterAll(async () => {
  if (!reachable) return;
  const ws = await db.select().from(t.workspaces).where(like(t.workspaces.domain, `%${RUN}%`));
  const ids = ws.map((w) => w.id);
  if (ids.length) {
    await db.delete(t.memberships).where(inArray(t.memberships.workspaceId, ids));
    await db.delete(t.invitations).where(inArray(t.invitations.workspaceId, ids));
    await db.delete(t.workspaces).where(inArray(t.workspaces.id, ids));
  }
});

const need = () => {
  if (!reachable) console.warn("[db tests] no database reachable — skipping");
  return reachable;
};

describe("ensureMembership — the claims, in order", () => {
  it("creates workspace #1 for the instance domain on first use, owner as admin", async () => {
    if (!need()) return;
    const m = await ensureMembership(db, OWNER, instance);
    expect(m?.role).toBe("admin");
    expect(m?.workspace.domain).toBe(DOMAIN);
    expect(m?.workspace.name).toBe(instance.companyName);
    // idempotent: the same workspace, not a second one
    const again = await ensureMembership(db, OWNER, instance);
    expect(again?.workspace.id).toBe(m?.workspace.id);
  });

  it("lets a colleague on the domain in as a member of the same workspace", async () => {
    if (!need()) return;
    const owner = await ensureMembership(db, OWNER, instance);
    const mate = await ensureMembership(db, MATE.toUpperCase(), instance);
    expect(mate?.role).toBe("member");
    expect(mate?.workspace.id).toBe(owner?.workspace.id);
    // stored lower-case, like every other user_id
    expect(mate?.userId).toBe(MATE);
  });

  it("gives an outsider nothing without an invitation", async () => {
    if (!need()) return;
    expect(await ensureMembership(db, OUTSIDER, instance)).toBeNull();
  });

  it("accepts a live invitation and marks it used", async () => {
    if (!need()) return;
    const owner = (await ensureMembership(db, OWNER, instance))!;
    const inv = await createInvitation(db, {
      workspaceId: owner.workspace.id,
      email: OUTSIDER,
      role: "admin",
      invitedBy: OWNER,
    });
    expect(inv.token.length).toBeGreaterThan(20);
    expect(await pendingInvitationFor(db, OUTSIDER)).toMatchObject({ id: inv.id });

    const guest = await ensureMembership(db, OUTSIDER, instance);
    expect(guest?.workspace.id).toBe(owner.workspace.id);
    expect(guest?.role).toBe("admin");
    expect(await pendingInvitationFor(db, OUTSIDER)).toBeNull();
    expect((await listInvitations(db, owner.workspace.id)).find((i) => i.id === inv.id)).toBeUndefined();
  });

  it("re-inviting replaces the earlier link", async () => {
    if (!need()) return;
    const owner = (await ensureMembership(db, OWNER, instance))!;
    const email = `twice-${RUN}@elsewhere.test`;
    const first = await createInvitation(db, { workspaceId: owner.workspace.id, email, role: "member", invitedBy: OWNER });
    const second = await createInvitation(db, { workspaceId: owner.workspace.id, email, role: "member", invitedBy: OWNER });
    const open = (await listInvitations(db, owner.workspace.id)).filter((i) => i.email === email);
    expect(open.map((i) => i.id)).toEqual([second.id]);
    expect(first.token).not.toBe(second.token);
  });
});

describe("roles", () => {
  it("never leaves a workspace without an admin", async () => {
    if (!need()) return;
    const ws = await createWorkspace(db, { name: `solo-${RUN}`, domain: `solo-${RUN}.test`, createdBy: `solo@solo-${RUN}.test` });
    const demote = await setMemberRole(db, ws.id, `solo@solo-${RUN}.test`, "member");
    expect(demote).toEqual({ ok: false, error: "A workspace needs at least one admin." });
    const remove = await removeMember(db, ws.id, `solo@solo-${RUN}.test`);
    expect(remove.ok).toBe(false);
  });

  it("promotes and demotes when another admin remains", async () => {
    if (!need()) return;
    const owner = (await ensureMembership(db, OWNER, instance))!;
    await ensureMembership(db, MATE, instance);
    expect(await setMemberRole(db, owner.workspace.id, MATE, "admin")).toEqual({ ok: true });
    expect((await getMembership(db, MATE))?.role).toBe("admin");
    expect(await setMemberRole(db, owner.workspace.id, OWNER, "member")).toEqual({ ok: true });
    // and back, so the other tests keep their owner-admin
    expect(await setMemberRole(db, owner.workspace.id, OWNER, "admin")).toEqual({ ok: true });
    const members = await listMembers(db, owner.workspace.id);
    expect(members.map((m) => m.userId)).toEqual(expect.arrayContaining([OWNER, MATE]));
  });
});
