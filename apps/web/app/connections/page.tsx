import { redirect } from "next/navigation";
import BackToFeed from "@/components/BackToFeed";
import { auth } from "@/auth";
import ConnectionsClient from "./connections-client";

export const dynamic = "force-dynamic";

export default async function ConnectionsPage() {
  const session = await auth();
  if (!session?.user?.email) redirect("/login");
  return (
    <>
      <header>
        <div className="hrow">
          <h1>Connections</h1>
          <div className="spacer"></div>
          <BackToFeed />
        </div>
      </header>
      <div className="pagewrap">
        <ConnectionsClient />
      </div>
    </>
  );
}
