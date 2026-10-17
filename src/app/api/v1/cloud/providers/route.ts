import { run, json } from "@/server/cloud/api";
import { listAuthProviders } from "@/server/cloud/auth-provider";

// Account providers a user can connect, with their real availability (Quark is BLOCKED_BY_EXTERNAL_AUTHORIZATION).
export async function GET(request: Request) {
  return run(request, async () => json({ providers: listAuthProviders() }));
}
