import type { z } from 'zod';
import { ValidationError } from './errors.js';

/** Parse a request body or query with zod; errors become 422 with per-field details. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new ValidationError(
      'Invalid input',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return r.data;
}
