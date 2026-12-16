import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { safeEqual } from "@/lib/safe-equal";

export const dynamic = "force-dynamic";

/** Verify the site password and, on success, set the gate cookie so the
 * browser can pass the middleware password wall. The cookie stores a random
 * token, never the password. */
export async function POST(req: Request) {
  const password = process.env.SITE_PASSWORD;
  const token = process.env.SITE_GATE_TOKEN;
  if (!password || !token) {
    // gate not configured → treat as open
    return NextResponse.json({ ok: true });
  }
  let submitted: string;
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    submitted = String((await req.json().catch(() => ({})))?.password ?? "");
  } else {
    submitted = String((await req.formData()).get("password") ?? "");
  }
  if (!safeEqual(submitted, password)) {
    return NextResponse.json({ ok: false, error: "Wrong password" }, { status: 401 });
  }
  (await cookies()).set(GATE_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 60, // 60 days
  });
  return NextResponse.json({ ok: true });
}

const GATE_COOKIE = "mc_gate";
