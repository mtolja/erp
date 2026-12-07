import { Body, Controller, Get, HttpCode, Inject, Logger, Post, Query, Req, Res } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { z } from 'zod';
import { AppError } from '../common/errors.js';
import { parse } from '../common/validation.js';
import { APP_CONFIG, entraConfigured, type AppConfig } from '../infra/config/config.js';
import { AuthService, type IssuedSession } from './auth.service.js';
import { SESSION_COOKIE } from './auth.types.js';
import { Public } from './decorators.js';

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private cookieOptions(expires?: Date): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.APP_BASE_URL.startsWith('https://'),
      sameSite: 'lax',
      path: '/',
      ...(expires ? { expires } : {}),
    };
  }

  private setSession(res: Response, s: IssuedSession): void {
    res.cookie(SESSION_COOKIE, s.token, this.cookieOptions(s.expiresAt));
  }

  private client(req: Request): { ip: string | undefined; userAgent: string | undefined } {
    return { ip: req.ip, userAgent: req.header('user-agent') };
  }

  /** Which sign-in methods the sign-in page should offer. */
  @Public()
  @Get('methods')
  methods(): { entra: boolean; devLogin: boolean; breakGlass: boolean } {
    return { entra: entraConfigured(this.config), devLogin: this.config.AUTH_DEV_LOGIN && this.config.NODE_ENV !== 'production', breakGlass: true };
  }

  @Public()
  @Get('login')
  async login(@Query('returnTo') returnTo: string | undefined, @Res() res: Response): Promise<void> {
    res.redirect(302, await this.auth.startLogin(returnTo ?? '/'));
  }

  @Public()
  @Get('callback')
  async callback(@Req() req: Request, @Res() res: Response): Promise<void> {
    const base = this.config.APP_BASE_URL.replace(/\/$/, '');
    try {
      const s = await this.auth.finishLogin(new URL(req.originalUrl, base), this.client(req));
      this.setSession(res, s);
      res.redirect(302, `${base}${s.returnTo}`);
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'sign_in_failed';
      // The browser only sees a short code; the log keeps the full reason for troubleshooting.
      this.logger.warn({ err, code, correlationId: req.id }, 'Entra sign-in refused');
      res.redirect(302, `${base}/signin?error=${encodeURIComponent(code)}`);
    }
  }

  @Public()
  @Post('break-glass')
  @HttpCode(200)
  async breakGlass(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const input = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(500), totp: z.string().regex(/^\d{6}$/) }), body);
    this.setSession(res, await this.auth.breakGlassLogin(input.email, input.password, input.totp, this.client(req)));
    return { ok: true };
  }

  @Public()
  @Post('dev-login')
  @HttpCode(200)
  async devLogin(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    const input = parse(z.object({ email: z.string().email(), roles: z.array(z.string()).min(1) }), body);
    this.setSession(res, await this.auth.devLogin(input.email, input.roles, this.client(req)));
    return { ok: true };
  }

  @Get('me')
  me(@Req() req: Request): { userId: string; email: string; displayName: string; roles: string[]; method: string; csrfToken: string } {
    const a = req.auth!;
    return { userId: a.userId, email: a.email, displayName: a.displayName, roles: a.roles, method: a.method, csrfToken: a.csrfToken };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    await this.auth.logout(req.auth!);
    res.clearCookie(SESSION_COOKIE, this.cookieOptions());
    return { ok: true };
  }
}
