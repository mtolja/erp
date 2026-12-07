import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from './errors.js';

/** Uniform error body: { error: { code, message, details? } }. Unknown errors never leak internals. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (exception instanceof AppError) {
      res.status(exception.status).json({ error: { code: exception.code, message: exception.message, details: exception.details } });
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).json({ error: { code: `http_${status}`, message: exception.message } });
      return;
    }
    // PostgreSQL privilege/immutability guards surface as 403, unique violations as 409.
    const pgCode = (exception as { code?: string }).code;
    if (pgCode === '42501') {
      res.status(403).json({ error: { code: 'forbidden', message: 'The database refused this change' } });
      return;
    }
    if (pgCode === '23505') {
      res.status(409).json({ error: { code: 'duplicate', message: 'A record with the same identity already exists' } });
      return;
    }
    this.logger.error(exception);
    res.status(500).json({ error: { code: 'internal_error', message: 'Unexpected error' } });
  }
}
