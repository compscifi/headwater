import "server-only";

const SUBNET_KEYS = {
  desearch: "DESEARCH_API_KEY",
  dataUniverse: "MACROCOSMOS_API_KEY",
  chutes: "CHUTES_API_KEY",
  itsAi: "ITSAI_API_KEY",
} as const;

export type SubnetId = keyof typeof SUBNET_KEYS;

function isSet(name: string): boolean {
  const value = process.env[name];
  return typeof value === "string" && value.trim().length > 0;
}

/** Reports only whether each key is present. Never returns a value. */
export function subnetConfiguration(): Record<SubnetId, { configured: boolean }> {
  return {
    desearch: { configured: isSet(SUBNET_KEYS.desearch) },
    dataUniverse: { configured: isSet(SUBNET_KEYS.dataUniverse) },
    chutes: { configured: isSet(SUBNET_KEYS.chutes) },
    itsAi: { configured: isSet(SUBNET_KEYS.itsAi) },
  };
}

export function buildVersion(): string {
  return process.env.VERCEL_GIT_COMMIT_SHA || "dev";
}
