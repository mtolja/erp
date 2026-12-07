import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { APP_CONFIG, loadConfig } from '../../src/infra/config/config.js';
import { OIDC_CLIENT, type OidcClaims, type OidcClient } from '../../src/auth/oidc.client.js';
import { APP_URL } from './db.js';

/** Fake Entra: start() returns a fixed URL; finish() returns whatever claims the test queued. */
export class FakeOidc implements OidcClient {
  next: OidcClaims | null = null;
  async start() {
    return { url: 'https://login.example/authorize?state=s1', state: `s-${Math.random()}`, nonce: 'n1', codeVerifier: 'v1' };
  }
  async finish(): Promise<OidcClaims> {
    if (!this.next) throw new Error('no claims queued');
    return this.next;
  }
}

export interface TestApp {
  app: INestApplication;
  oidc: FakeOidc;
  close(): Promise<void>;
}

export async function createTestApp(
  tenantId: string,
  env: Record<string, string> = {},
  /** Replace providers, e.g. [[VIES_CLIENT, fakeVies]]. */
  overrides: [token: symbol | string | (abstract new (...args: never[]) => unknown), value: unknown][] = [],
): Promise<TestApp> {
  const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: APP_URL, TENANT_ID: tenantId, AUTH_DEV_LOGIN: 'true', ENTRA_TENANT_ID: 'dir-1', VIES_ENABLED: 'false', ...env });
  const oidc = new FakeOidc();
  let builder = Test.createTestingModule({ imports: [AppModule] }).overrideProvider(APP_CONFIG).useValue(config).overrideProvider(OIDC_CLIENT).useValue(oidc);
  for (const [token, value] of overrides) builder = builder.overrideProvider(token).useValue(value);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return { app, oidc, close: () => app.close() };
}

/** Signs in through the development login and returns an agent that sends the cookie and CSRF header. */
export async function signIn(app: INestApplication, email: string, roles: string[]) {
  const agent = request.agent(app.getHttpServer());
  await agent.post('/api/auth/dev-login').send({ email, roles }).expect(200);
  const me = await agent.get('/api/auth/me').expect(200);
  const csrf = me.body.csrfToken as string;
  return {
    agent,
    userId: me.body.userId as string,
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set('x-csrf-token', csrf).send(body ?? {}),
    put: (url: string, body?: object) => agent.put(url).set('x-csrf-token', csrf).send(body ?? {}),
    patch: (url: string, body?: object) => agent.patch(url).set('x-csrf-token', csrf).send(body ?? {}),
    delete: (url: string, body?: object) => agent.delete(url).set('x-csrf-token', csrf).send(body ?? {}),
    /** Posts raw bytes (file uploads) with the given content type. */
    upload: (url: string, bytes: Buffer, contentType: string, fileName = 'file') => agent.post(url).set('x-csrf-token', csrf).set('content-type', contentType).set('x-file-name', fileName).send(bytes),
  };
}
