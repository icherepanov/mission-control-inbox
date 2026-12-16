import { getInstanceConfig, ownerIsUnset } from "@mission-control/config";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import Onboarding from "./onboarding-client";

export const dynamic = "force-dynamic";

export default async function OnboardingPage() {
  const session = await auth();
  const email = (session?.user?.email ?? "").toLowerCase();
  if (!email) redirect("/login");
  // what is already known about them, so the form starts filled in: the config
  // for the owner, the Google account for everyone else
  const { owner } = getInstanceConfig();
  const isOwner = !ownerIsUnset() && email === owner.email.toLowerCase();
  const named = isOwner && owner.name !== "Owner";
  return (
    <Onboarding
      email={email}
      knownName={named ? owner.name : (session?.user?.name ?? "")}
      knownRole={named ? owner.role : ""}
    />
  );
}
