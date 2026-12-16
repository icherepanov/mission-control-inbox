import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import ThemeSync from "@/components/ThemeSync";

/* Inter Variable, with the "cv01" and "ss03" alternates and optical sizes
 * switched on in globals.css. It covers Latin, Greek and Cyrillic, so text in
 * those scripts does not fall back to the system sans. The italic is left
 * out: the browser slants the rare <em>. Monospace is the system's (SF Mono
 * on a Mac). */
const inter = localFont({
  src: "../node_modules/inter-ui/variable/InterVariable.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  title: "Mission Control",
  description: "AI-first triage cockpit",
  manifest: "/manifest.webmanifest",
  // apple declared EXPLICITLY: setting `icons` at all suppresses the
  // apple-icon.tsx file convention's auto-injected <link>, and without the
  // tag iOS installs a page screenshot instead of the icon
  icons: {
    icon: "/icon.svg",
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
  },
  // installable on the iPhone home screen: full-screen, no Safari chrome.
  // "default" adapts the status-bar text to the theme (black-translucent
  // forced white text over the near-white light theme — unreadable clock).
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Mission Control",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // draw edge-to-edge on notched phones; safe-area insets keep content clear
  viewportFit: "cover",
  themeColor: [
    // the header colour of each theme (globals.css --headfoot)
    { media: "(prefers-color-scheme: light)", color: "#FFFFFF" },
    { media: "(prefers-color-scheme: dark)", color: "#1C1D22" },
  ],
};

/** Theme boot: apply saved theme before first paint (no FOUC). */
const themeBoot = `
try {
  var m = localStorage.getItem("mc_theme") || "auto";
  var eff = m === "auto" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : m;
  document.documentElement.setAttribute("data-theme", eff);
  // text size (lib/text-size.ts): the scale on the root font size, per device
  var t = Number(localStorage.getItem("mc_text_scale"));
  if (t >= 0.7 && t <= 2) document.documentElement.style.setProperty("--text-scale", String(t));
} catch (e) {}
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="light"
      className={inter.variable}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBoot }} />
      </head>
      <body tabIndex={-1}>
        <ThemeSync />
        {children}
      </body>
    </html>
  );
}
