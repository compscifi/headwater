import { connection } from "next/server";

import { buildVersion, subnetConfiguration } from "@/server/env";

export async function GET() {
  await connection();
  return Response.json(
    {
      ok: true,
      version: buildVersion(),
      time: new Date().toISOString(),
      subnets: subnetConfiguration(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
