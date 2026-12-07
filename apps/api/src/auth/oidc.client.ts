import * as client from 'openid-client';

export interface OidcClaims {
  /** Entra object ID of the user (stable). */
  oid: string;
  /** Entra directory (tenant) ID; must match the configured one. */
  tid: string;
  email: string;
  name: string;
  /** Security group object IDs. Empty when the groups claim is missing. */
  groups: string[];
  /** True when the token says groups were too many to include (overage), so they must not be trusted as complete. */
  groupsOverage: boolean;
  amr: string[];
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** Narrow interface over the OIDC library, so the sign-in logic can be tested with a fake provider. */
export interface OidcClient {
  start(): Promise<AuthorizationRequest>;
  finish(callbackUrl: URL, expected: { state: string; nonce: string; codeVerifier: string }): Promise<OidcClaims>;
}

export const OIDC_CLIENT = Symbol('OIDC_CLIENT');

/** Microsoft Entra ID through openid-client: authorization code flow with PKCE (spec §6). */
export class EntraOidcClient implements OidcClient {
  private configPromise: Promise<client.Configuration> | undefined;

  constructor(
    private readonly opts: { tenantId: string; clientId: string; clientSecret: string; redirectUri: string },
  ) {}

  private config(): Promise<client.Configuration> {
    this.configPromise ??= client.discovery(
      new URL(`https://login.microsoftonline.com/${this.opts.tenantId}/v2.0`),
      this.opts.clientId,
      this.opts.clientSecret,
    );
    return this.configPromise;
  }

  async start(): Promise<AuthorizationRequest> {
    const config = await this.config();
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: this.opts.redirectUri,
      scope: 'openid profile email',
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: 'S256',
      state,
      nonce,
      response_mode: 'query',
    });
    return { url: url.href, state, nonce, codeVerifier };
  }

  async finish(callbackUrl: URL, expected: { state: string; nonce: string; codeVerifier: string }): Promise<OidcClaims> {
    const config = await this.config();
    const tokens = await client.authorizationCodeGrant(config, callbackUrl, {
      pkceCodeVerifier: expected.codeVerifier,
      expectedState: expected.state,
      expectedNonce: expected.nonce,
      idTokenExpected: true,
    });
    const c = tokens.claims();
    if (!c) throw new Error('No ID token claims');
    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const names = c._claim_names as Record<string, unknown> | undefined;
    return {
      oid: str(c.oid),
      tid: str(c.tid),
      email: str(c.email) || str(c.preferred_username),
      name: str(c.name),
      groups: Array.isArray(c.groups) ? c.groups.filter((g): g is string => typeof g === 'string') : [],
      groupsOverage: Boolean(names && 'groups' in names),
      amr: Array.isArray(c.amr) ? c.amr.filter((a): a is string => typeof a === 'string') : [],
    };
  }
}
