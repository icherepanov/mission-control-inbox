import { getInstanceConfig, ownerIsUnset } from "@mission-control/config";
import { redirect } from "next/navigation";
import { auth, isDevLoginEnabled, signIn } from "@/auth";

export default async function LoginPage() {
  const session = await auth();
  if (session?.user?.email) redirect("/");
  const cfg = getInstanceConfig();

  return (
    <div className="loginwrap">
      <div className="logincard">
        <h1>Mission Control</h1>
        {ownerIsUnset(cfg) ? (
          <p>
            Nobody owns this instance yet. Set <b>OWNER_EMAIL</b> in the
            environment to the Google account that should, then restart.
          </p>
        ) : (
          <p>
            One inbox for Gmail, Slack and Linear at <b>{cfg.owner.company}</b>.
            Sign in with your work account.
          </p>
        )}
        <form
          action={async () => {
            "use server";
            await signIn("google", { redirectTo: "/" });
          }}
        >
          <button className="primary" style={{ width: "100%" }} type="submit">
            Sign in with Google
          </button>
        </form>
        {isDevLoginEnabled() && (
          <form
            action={async () => {
              "use server";
              await signIn("devlogin", { redirectTo: "/" });
            }}
          >
            <button className="ghost" style={{ width: "100%" }} type="submit">
              Dev login as {cfg.owner.email}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
