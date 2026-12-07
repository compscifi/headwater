import { connection } from "next/server";

import { PIPELINE_CONNECTED } from "@/lib/pipeline-status";
import { buildVersion, subnetConfiguration } from "@/server/env";

export async function GET() {
  await connection();
  return Response.json(
    {
      ok: true,
      version: buildVersion(),
      time: new Date().toISOString(),
      pipeline: PIPELINE_CONNECTED ? "connected" : "not connected",
      subnets: subnetConfiguration(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
