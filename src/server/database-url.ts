// Resolves the PostgreSQL connection string for the app, the seed script and
// the Prisma CLI. DATABASE_URL wins when set. Otherwise the URL is assembled
// from DATABASE_HOST / DATABASE_PORT / DATABASE_USER / DATABASE_PASSWORD /
// DATABASE_NAME with every part percent-encoded, so a password may contain
// '/', '@', ':', '%' or any other character. Docker Compose uses the pieces
// because its variable interpolation cannot URL-encode.
// No `server-only`: prisma.config.ts and prisma/seed.ts import this module.

type Env = Record<string, string | undefined>;

export function databaseUrl(env: Env = process.env): string | undefined {
  const direct = env.DATABASE_URL?.trim();
  if (direct) return direct;
  const host = env.DATABASE_HOST?.trim();
  if (!host) return undefined;
  const user = env.DATABASE_USER ?? "";
  const password = env.DATABASE_PASSWORD ?? "";
  const auth = user ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@` : "";
  const port = env.DATABASE_PORT?.trim() || "5432";
  return `postgresql://${auth}${host}:${port}/${encodeURIComponent(env.DATABASE_NAME ?? "")}`;
}
