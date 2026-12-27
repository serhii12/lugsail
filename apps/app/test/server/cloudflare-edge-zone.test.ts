import { memoryPhase } from "../../hosting/cloudflare/edge/internal/memory.ts";
import { zoneOn } from "../../hosting/cloudflare/edge/internal/zone.ts";
import { edgeZoneContract } from "../contracts/cloudflare-edge-zone.ts";

edgeZoneContract("a zone in memory", async ({ hostnames = ["app.example.com"], ...start }) => {
  const phase = memoryPhase(start);

  return { ...phase, zone: zoneOn(phase, hostnames) };
});
