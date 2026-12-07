import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  /** Listen address. Servers keep the default: only nginx on the same host talks to the API. */
  HOST: z.string().min(1).default('127.0.0.1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  /** Application connection, as the non-owner role erp_app (row-level security applies). */
  DATABASE_URL: z.string().min(1).default('postgres://erp_app:erp_app@localhost:5432/erp_dev'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  /** Single issuing tenant at launch (spec §2); multi-tenant routing can come later. */
  TENANT_ID: z.string().uuid().optional(),
  /** Public base URL of the web app, e.g. https://erp.example.hr (OIDC redirect, links in emails). */
  APP_BASE_URL: z.string().url().default('http://localhost:5173'),
  /** Microsoft Entra ID (spec §6). Required unless only break-glass or dev login is used. */
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  SESSION_TTL_HOURS: z.coerce.number().min(1).max(24).default(8),
  /** Local development sign-in without Entra. Refused in production. */
  AUTH_DEV_LOGIN: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Check EU VAT IDs in the European Commission's VIES service (off for offline development). */
  VIES_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** 32 random bytes, base64. Encrypts secrets stored in the database. */
  SECRETS_KEY: z.string().optional(),
  /**
   * MER (moj-eRačun) e-invoice intermediary (spec §5.2). `mock` simulates MER locally and is the
   * default until credentials exist; `demo` uses demo.moj-eracun.hr; `live` the production service.
   * Credentials come only from the server's environment file, never from the repository.
   */
  MER_MODE: z.enum(['mock', 'demo', 'live']).default('mock'),
  MER_USERNAME: z.string().optional(),
  MER_PASSWORD: z.string().optional(),
  /** Our OIB as MER knows it. */
  MER_COMPANY_ID: z.string().optional(),
  MER_COMPANY_BU: z.string().optional(),
  /** Issued by MER for this software. */
  MER_SOFTWARE_ID: z.string().optional(),
  MER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(30_000),
  /**
   * Invoice email (spec §5.3). `log` records the message without sending (development default);
   * `smtp` sends through the company's own mail server or a configured SMTP account.
   */
  MAIL_MODE: z.enum(['log', 'smtp']).default('log'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  /** true = TLS from the start (port 465); false = STARTTLS, which is then required. */
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  /** Domains From/Reply-To may use: the ones with SPF, DKIM and DMARC set up, comma separated. */
  MAIL_ALLOWED_DOMAINS: z
    .string()
    .default('example.hr')
    .transform((v) => v.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean)),
  /** Envelope sender for bounces, e.g. bounces@example.hr; each message gets bounces+<attempt>@... */
  MAIL_BOUNCE_ADDRESS: z.string().email().optional(),
  /** The bounce mailbox, read over IMAP to find undelivered invoices. Optional. */
  IMAP_HOST: z.string().optional(),
  IMAP_PORT: z.coerce.number().int().min(1).max(65535).default(993),
  IMAP_USER: z.string().optional(),
  IMAP_PASSWORD: z.string().optional(),
  /** How often the worker looks for due outbox work, in milliseconds. */
  WORKER_POLL_MS: z.coerce.number().int().min(200).max(60_000).default(2000),
});

export type AppConfig = z.infer<typeof schema>;

/** Parse and validate the environment once at start-up; fail fast on bad values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  const c = parsed.data;
  if (c.NODE_ENV === 'production') {
    if (c.DATABASE_URL.includes('erp_app:erp_app@')) throw new Error('Invalid configuration: the development database password cannot be used in production');
    if (c.AUTH_DEV_LOGIN) throw new Error('Invalid configuration: AUTH_DEV_LOGIN cannot be enabled in production');
    if (!c.SECRETS_KEY) throw new Error('Invalid configuration: SECRETS_KEY is required in production');
    if (!c.TENANT_ID) throw new Error('Invalid configuration: TENANT_ID is required in production');
    if (!c.APP_BASE_URL.startsWith('https://')) throw new Error('Invalid configuration: APP_BASE_URL must use https in production');
    if (c.MER_MODE === 'mock') throw new Error('Invalid configuration: MER_MODE=mock cannot be used in production; use demo or live');
    if (c.MAIL_MODE === 'log') throw new Error('Invalid configuration: MAIL_MODE=log cannot be used in production; configure SMTP');
  }
  if (c.MAIL_MODE === 'smtp' && !c.SMTP_HOST) throw new Error('Invalid configuration: MAIL_MODE=smtp needs SMTP_HOST');
  if (c.IMAP_HOST && (!c.IMAP_USER || !c.IMAP_PASSWORD)) throw new Error('Invalid configuration: IMAP_HOST needs IMAP_USER and IMAP_PASSWORD');
  if (c.MER_MODE !== 'mock') {
    const missing = (['MER_USERNAME', 'MER_PASSWORD', 'MER_COMPANY_ID', 'MER_SOFTWARE_ID'] as const).filter((k) => !c[k]);
    if (missing.length) throw new Error(`Invalid configuration: MER_MODE=${c.MER_MODE} needs ${missing.join(', ')}`);
  }
  return c;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

/** Fixed key for local development and tests only; production refuses to start without SECRETS_KEY. */
export const DEV_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');

export function secretsKey(c: AppConfig): string {
  return c.SECRETS_KEY ?? DEV_SECRETS_KEY;
}

export function entraConfigured(c: AppConfig): boolean {
  return Boolean(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && c.ENTRA_CLIENT_SECRET);
}
