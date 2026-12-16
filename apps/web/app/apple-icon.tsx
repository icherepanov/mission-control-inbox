import { ImageResponse } from "next/og";

/* The iPhone home-screen icon (iOS ignores manifest icons and takes only
 * apple-touch-icon, which must be PNG). Rendered at build time from the same
 * radar mark as public/icon.svg; iOS masks its own corners, so the tile fills
 * edge to edge with the dark ground. */

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  const bar = { position: "absolute" as const, background: "#4fd1c5", borderRadius: 4 };
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: "#14171c",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            width: 106,
            height: 106,
            borderRadius: "50%",
            border: "7px solid rgba(21, 122, 110, 0.55)",
          }}
        />
        <div
          style={{
            position: "absolute",
            width: 64,
            height: 64,
            borderRadius: "50%",
            border: "7px solid #2aa393",
          }}
        />
        <div
          style={{
            position: "absolute",
            width: 26,
            height: 26,
            borderRadius: "50%",
            background: "#4fd1c5",
          }}
        />
        <div style={{ ...bar, top: 11, width: 7, height: 25 }} />
        <div style={{ ...bar, bottom: 11, width: 7, height: 25 }} />
        <div style={{ ...bar, left: 11, width: 25, height: 7 }} />
        <div style={{ ...bar, right: 11, width: 25, height: 7 }} />
      </div>
    ),
    size,
  );
}
