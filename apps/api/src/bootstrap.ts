import { type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppExceptionFilter } from './common/exception.filter.js';
import { MAX_LOGO_BYTES } from './documents/document-templates.service.js';

/** Shared HTTP setup for main.ts and tests. */
export function configureApp(app: INestApplication): void {
  app.use(helmet());
  app.use(cookieParser());
  // Logo uploads arrive as the raw image bytes (no multipart parsing); JSON stays at its default limit.
  // JSON up to 1 MB: a usage batch of 500 records fits with room to spare.
  (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' });
  (app as NestExpressApplication).useBodyParser('raw', { type: ['image/png', 'image/jpeg'], limit: MAX_LOGO_BYTES });
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.useGlobalFilters(new AppExceptionFilter());
  app.enableShutdownHooks();
}
