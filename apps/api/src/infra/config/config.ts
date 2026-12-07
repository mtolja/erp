import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Application connection, as the non-owner role erp_app (row-level security applies). */
  DATABASE_URL: z.string().min(1).default('postgres://erp_app:erp_app@localhost:5432/erp_dev'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  /** Single issuing tenant at launch (spec §2); multi-tenant routing can come later. */
  TENANT_ID: z.string().uuid().optional(),
});

export type AppConfig = z.infer<typeof schema>;

/** Parse and validate the environment once at start-up; fail fast on bad values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.DATABASE_URL.includes('erp_app:erp_app@')) {
    throw new Error('Invalid configuration: the development database password cannot be used in production');
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
