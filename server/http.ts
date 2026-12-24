import type { Request, RequestHandler, ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { CommerceError } from './commerce/schemas.js';

export class HttpError extends Error {
  readonly name = 'HttpError';
  constructor(readonly code: string, message: string, readonly status: number) {
    super(message);
  }
}

export function errorDetails(error: unknown) {
  if (error instanceof HttpError || error instanceof CommerceError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof ZodError) {
    return { status: 400, code: 'INVALID_INPUT', message: error.issues.map(issue => `${issue.path.join('.') || 'request'}: ${issue.message}`).join(' • ') };
  }
  if (error instanceof SyntaxError && 'status' in error && error.status === 400) {
    return { status: 400, code: 'INVALID_JSON', message: 'Send a valid JSON object.' };
  }
  if (error instanceof Error && 'status' in error && error.status === 413) {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeded the size limit.' };
  }
  return { status: 500, code: 'SERVER_ERROR', message: 'Twiggy could not complete that request.' };
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error);
  const { status, code, message } = errorDetails(error);
  if (status >= 500) console.error('Unhandled application error:', error instanceof Error ? error.name : typeof error);
  res.status(status).json({ error: { code, message } });
};

export const verifyOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.get('origin');
  if (!origin || req.method === 'GET' || req.method === 'HEAD') return next();
  const configured = process.env.TRUSTED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean) ?? [];
  const own = process.env.PUBLIC_ORIGIN;
  const dev = process.env.NODE_ENV === 'production' ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173'];
  const host = req.get('host');
  const observed = host ? `${req.protocol}://${host}` : undefined;
  if ([own, observed, ...dev, ...configured].includes(origin)) return next();
  return next(new HttpError('UNTRUSTED_ORIGIN', 'This origin cannot submit requests to Twiggy.', 403));
};

export function rateLimit(maximum: number, key?: (req: Request) => string): RequestHandler {
  const requests = new Map<string, { count: number; expires: number }>();
  let sweepAt = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now > sweepAt) {
      for (const [id, entry] of requests) if (entry.expires <= now) requests.delete(id);
      sweepAt = now + 60_000;
    }
    const id = key?.(req) ?? req.ip ?? 'local';
    const entry = requests.get(id);
    const active = entry && entry.expires > now ? entry : { count: 0, expires: now + 60_000 };
    if (active.count >= maximum) {
      res.setHeader('Retry-After', Math.ceil((active.expires - now) / 1000));
      return next(new HttpError('RATE_LIMITED', 'Try again in a minute.', 429));
    }
    active.count++;
    requests.set(id, active);
    return next();
  };
}
