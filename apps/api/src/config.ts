import { z } from 'zod';

/** Environment. Production requires HTTPS PUBLIC_ORIGIN and a shared SESSION_SECRET. */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4322),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  PG_TLS: z.enum(['0', '1']).default('0'),
  PG_CA_FILE: z.string().optional(),
  PG_PRIVATE_NETWORK: z.enum(['0', '1']).default('0'),
  SESSION_SECRET: z.string().optional(),
  PUBLIC_ORIGIN: z.string().optional(),
  CORS_ORIGINS: z.string().default(''),
  TRUST_PROXY: z.string().default('loopback'),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  YINGJI_READ_ONLY: z.enum(['0', '1']).default('0'),
  YINGJI_DATA_DIR: z.string().optional(),
  YINGJI_ASSETS_DIR: z.string().optional(),
  PUBLIC_ASSET_BASE: z.string().optional(),
  ASSET_STORAGE: z.enum(['local', 's3']).default('local'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(['0', '1']).default('0'),
  POSTER_SOURCE_HOSTS: z.string().optional(),
  BOOTSTRAP_ADMIN_USERNAME: z.string().default('admin'),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  LOG_LEVEL: z.string().default('info'),
  COMIC_SHELF_SCHEDULER: z.enum(['0', '1']).default('1'),
  NOVEL_SHELF_WARM: z.enum(['0', '1']).default('1'),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error('Invalid environment: ' + issues);
  }
  cached = parsed.data;
  if (cached.NODE_ENV === 'production') {
    if (!cached.PUBLIC_ORIGIN?.startsWith('https://')) throw new Error('Production requires HTTPS PUBLIC_ORIGIN');
    if (!cached.SESSION_SECRET || cached.SESSION_SECRET.length < 32) throw new Error('Production requires a shared SESSION_SECRET (32+ characters)');
    if (!['s3', 'local'].includes(cached.ASSET_STORAGE)) throw new Error('Production requires ASSET_STORAGE=s3 or local');
    if (cached.ASSET_STORAGE === 'local' && !cached.PUBLIC_ASSET_BASE?.startsWith('https://')) {
      throw new Error('ASSET_STORAGE=local requires an HTTPS PUBLIC_ASSET_BASE');
    }
  }
  return cached;
}

/** For tests: allow overriding env between cases. */
export function resetEnv(): void {
  cached = null;
}
