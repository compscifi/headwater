/** Will serve the stored raw subnet response (keys redacted) for one call. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ callId: string }> },
) {
  await params;
  return Response.json(
    { error: "not found" },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}
