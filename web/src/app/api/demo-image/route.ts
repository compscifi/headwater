import { findDemoImage } from "@/server/demo-images";

/**
 * One photograph behind a sample receipt, by the receipt's own reference:
 * `?media=<a copy's media_url>` or `?sha256=<an uploaded sample image's hash>`. Read only; anything not in
 * the demo-image index is a 404.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const image = await findDemoImage({ media: params.get("media"), sha256: params.get("sha256") });
  if (!image) return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  return new Response(image.bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": image.type,
      "Content-Length": String(image.bytes.byteLength),
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "X-Robots-Tag": "noindex",
    },
  });
}
