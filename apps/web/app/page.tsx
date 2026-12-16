import { getInstanceConfig } from "@mission-control/config";
import { getDb, getUserProfile } from "@mission-control/db";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import Stage from "@/components/Stage";

export const dynamic = "force-dynamic";

export default async function FeedPage() {
  const session = await auth();
  const email = (session?.user?.email ?? "").toLowerCase();
  if (!email) redirect("/login");

  // new teammates go through onboarding first; the instance owner's
  // identity is baked into the config, so they skip it
  const owner = getInstanceConfig().owner.email.toLowerCase();
  if (email !== owner) {
    const profile = await getUserProfile(getDb(), email);
    if (!profile?.onboardedAt) redirect("/onboarding");
  }
  return (
    <Stage
      me={{
        email,
        name: session?.user?.name ?? null,
        image: session?.user?.image ?? null,
      }}
    />
  );
}
