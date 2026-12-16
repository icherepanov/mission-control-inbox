import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Mission Control",
    short_name: "Mission Control",
    description: "AI-first triage cockpit",
    start_url: "/",
    display: "standalone",
    background_color: "#141519",
    theme_color: "#141519",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      // the PNG apple-icon route doubles as the raster fallback for
      // launchers that don't take SVG
      { src: "/apple-icon", sizes: "180x180", type: "image/png" },
    ],
  };
}
