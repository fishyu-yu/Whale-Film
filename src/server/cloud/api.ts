import "server-only";
import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { getUser } from "../session";
import type { Actor } from "./access";
import { CloudError, HTTP_STATUS } from "./errors";

// Shared plumbing for the /api/v1 cloud routes: authentication, same-origin
// check for state-changing requests, body validation and error mapping.
// Handlers never read a user id from the request: the actor is the session.

const noStore = { "Cache-Control": "no-store" };

export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // non-browser clients and same-origin GET navigations
  try {
    return new URL(origin).host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

export async function run(request: Request, handler: (actor: Actor) => Promise<Response>): Promise<Response> {
  try {
    const user = await getUser();
    if (!user) return json({ error: "AUTH_REQUIRED", message: "请先登录。" }, 401);
    if (user.banned) return json({ error: "FORBIDDEN", message: "账号已被停用。" }, 403);
    if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request)) {
      return json({ error: "FORBIDDEN", message: "跨站请求被拒绝。" }, 403);
    }
    return await handler({ id: user.id, role: user.role });
  } catch (err) {
    // Let Next.js interrupts (prerender, redirect, not-found) through; only real failures are handled here.
    unstable_rethrow(err);
    if (err instanceof CloudError) return json({ error: err.code, message: err.message }, HTTP_STATUS[err.code]);
    if (err instanceof z.ZodError) return json({ error: "BAD_REQUEST", message: "请求参数无效。" }, 400);
    // Never echo internals; the message may carry provider or database details.
    logger.error({ err }, "cloud api error");
    return json({ error: "INTERNAL", message: "服务暂时不可用，请稍后重试。" }, 500);
  }
}

export async function body<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  const ct = request.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) throw new CloudError("BAD_REQUEST", "需要 JSON 请求体。");
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new CloudError("BAD_REQUEST", "请求参数无效。");
  return parsed.data;
}

/** Optional JSON body for POST routes that work without one. */
export async function optionalBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  const text = await request.text();
  if (!text.trim()) return schema.parse({});
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CloudError("BAD_REQUEST", "请求体不是有效的 JSON。");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new CloudError("BAD_REQUEST", "请求参数无效。");
  return parsed.data;
}
