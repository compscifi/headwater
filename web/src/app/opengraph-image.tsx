import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { ImageResponse } from "next/og";

export const alt = "Headwater. Trace anything upstream.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Rendered once at build: the survey plate, with the name set in its empty left half, level with the spring. */
export default async function Image() {
  const dir = join(process.cwd(), "src/app/og");
  const [plate, geist] = await Promise.all([readFile(join(dir, "plate.jpg")), readFile(join(dir, "Geist-Medium.otf"))]);
  return new ImageResponse(
    (
      <div style={{ display: "flex", width: "100%", height: "100%", background: "#0d0c0a" }}>
        <img src={`data:image/jpeg;base64,${plate.toString("base64")}`} alt="" width={1200} height={630} style={{ position: "absolute", top: 0, left: 0 }} />
        <div style={{ display: "flex", flexDirection: "column", position: "absolute", top: 96, left: 80 }}>
          <div style={{ fontSize: 76, lineHeight: 1, letterSpacing: "-0.035em", color: "#efe9d8" }}>Headwater</div>
          <div style={{ marginTop: 20, fontSize: 28, lineHeight: 1.2, letterSpacing: "-0.01em", color: "#b8b1a1" }}>Trace anything upstream.</div>
        </div>
      </div>
    ),
    { ...size, fonts: [{ name: "Geist", data: geist, weight: 500, style: "normal" }] },
  );
}
