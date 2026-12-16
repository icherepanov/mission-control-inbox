import { redirect } from "next/navigation";
import BackToFeed from "@/components/BackToFeed";
import { auth } from "@/auth";
import AdminClient from "./admin-client";

export const dynamic = "force-dynamic";

/** Workspace administration: members, roles, invitations. The page only
 * checks for a session; the API decides who is an admin, so a member who
 * types the URL sees the refusal in words, not a broken page. */
export default async function AdminPage() {
  const session = await auth();
  if (!session?.user?.email) redirect("/login");
  return (
    <>
      <header>
        <div className="hrow">
          <h1>Workspace</h1>
          <div className="spacer"></div>
          <BackToFeed />
        </div>
      </header>
      <main className="pagewrap">
        <AdminClient />
      </main>
    </>
  );
}
