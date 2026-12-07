import { type INestApplication } from '@nestjs/common';
import helmet from 'helmet';
import { AppExceptionFilter } from './common/exception.filter.js';

/** Shared HTTP setup for main.ts and tests. */
export function configureApp(app: INestApplication): void {
  app.use(helmet());
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.useGlobalFilters(new AppExceptionFilter());
  app.enableShutdownHooks();
}
