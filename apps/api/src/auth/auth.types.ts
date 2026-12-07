export interface AuthContext {
  tenantId: string;
  userId: string;
  email: string;
  displayName: string;
  roles: string[];
  mfa: boolean;
  method: 'entra' | 'break_glass' | 'dev';
  csrfToken: string;
  sessionHash: Buffer;
}

export const SESSION_COOKIE = 'erp_session';

// The AuthGuard puts the signed-in user on the Express request.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
