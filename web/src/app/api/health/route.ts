import { connection } from "next/server";

import { buildVersion, subnetConfiguration } from "@/server/env";
import { hasLiveKeys } from "@/server/plan";

export async function GET() {
  await connection();
  return Response.json(
    {
      ok: true,
      version: buildVersion(),
      time: new Date().toISOString(),
      // Offline (`mode: "sample"`): hand-written subnet answers with real image matching. Live calls the subnets.
      pipeline: hasLiveKeys() ? "live" : "offline",
      mode: hasLiveKeys() ? "live" : "sample",
      subnets: subnetConfiguration(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
