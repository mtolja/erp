import { type INestApplication } from '@nestjs/common';
import helmet from 'helmet';

/** Shared HTTP setup for main.ts and tests. */
export function configureApp(app: INestApplication): void {
  app.use(helmet());
  app.setGlobalPrefix('api', { exclude: ['health'] });
  app.enableShutdownHooks();
}
