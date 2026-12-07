import { type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppExceptionFilter } from './common/exception.filter.js';
import { DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from './payables/document-limits.js';

/** Shared HTTP setup for main.ts and tests. */
export function configureApp(app: INestApplication): void {
  // nginx on the same host is the only proxy: trust its X-Forwarded-For so req.ip is the real client.
  (app as NestExpressApplication).set('trust proxy', 'loopback');
  app.use(helmet());
  app.use(cookieParser());
  // JSON up to 1 MB: a usage batch of 500 records fits with room to spare.
  (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' });
  // Uploads (logos, supplier invoice documents) arrive as the raw file bytes, no multipart parsing.
  // The parser allows the largest upload; each service checks its own, smaller limit (logos 512 KB).
  (app as NestExpressApplication).useBodyParser('raw', { type: ['image/png', 'image/jpeg', ...DOCUMENT_TYPES], limit: MAX_DOCUMENT_BYTES });
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.useGlobalFilters(new AppExceptionFilter());
  app.enableShutdownHooks();
}
