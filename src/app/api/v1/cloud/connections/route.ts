import { z } from "zod";
import { db } from "@/lib/db";
import { json, run } from "@/server/cloud/api";
import { listConnections } from "@/server/cloud/connections";

const scopeParam = z.enum(["private", "global"]).default("private");

// Lists the caller's own PRIVATE connections, or (administrators) all GLOBAL ones.
// Connections are created by completing a QR authorisation (POST /api/v1/cloud/auth/start); there is no
// endpoint that accepts credentials.
export async function GET(request: Request) {
  return run(request, async (actor) => {
    const scope = scopeParam.parse(new URL(request.url).searchParams.get("scope") ?? undefined);
    const connections = await listConnections(db, actor, scope === "global" ? "GLOBAL" : "PRIVATE");
    return json({ connections });
  });
}
