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
      pipeline: hasLiveKeys() ? "live" : "sample replay",
      // `sample` replays hand-written subnet responses; `live` calls the subnets.
      mode: hasLiveKeys() ? "live" : "sample",
      subnets: subnetConfiguration(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
