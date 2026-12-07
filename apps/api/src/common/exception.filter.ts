import { ArgumentsHost, Catch, HttpException, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError } from './errors.js';

/** Uniform error body: { error: { code, message, details? } }. Unknown errors never leak internals. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    // Quote this ID when reporting a problem: it finds the request's log lines and audit events.
    const correlationId = String(req.id ?? '');
    const send = (status: number, code: string, message: string, details?: unknown): void => {
      res.status(status).json({ error: { code, message, details, correlationId } });
    };

    if (exception instanceof AppError) {
      if (exception.status >= 500) this.logger.error({ err: exception, correlationId }, exception.message);
      send(exception.status, exception.code, exception.message, exception.details);
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      send(status, `http_${status}`, exception.message);
      return;
    }
    // PostgreSQL guards: privilege/immutability triggers -> 403, unique violations -> 409.
    const pgError = exception as { code?: string; message?: string; constraint?: string };
    if (pgError.code === '42501') {
      this.logger.warn({ correlationId, reason: pgError.message }, 'Database refused a change');
      send(403, 'forbidden', `The database refused this change: ${pgError.message ?? ''}`.trim());
      return;
    }
    if (pgError.code === '23505') {
      send(409, 'duplicate', 'A record with the same identity already exists', { constraint: pgError.constraint });
      return;
    }
    this.logger.error({ err: exception, correlationId }, 'Unhandled error');
    send(500, 'internal_error', `Unexpected error. Quote reference ${correlationId} when reporting it.`);
  }
}
