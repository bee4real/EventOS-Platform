import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorHandler, HttpError } from './errors.js';

afterEach(() => vi.restoreAllMocks());

const appThrowing = (error) => {
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.post('/x', () => {
    throw error;
  });
  app.use(errorHandler);
  return app;
};

describe('errorHandler', () => {
  it('returns the HttpError status, code and issues', async () => {
    const res = await request(
      appThrowing(new HttpError(400, 'validation_failed', { issues: [{ path: 'email' }] })),
    ).post('/x');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'validation_failed', issues: [{ path: 'email' }] });
  });

  it('maps oversized and malformed JSON bodies to stable codes', async () => {
    const app = appThrowing(new Error('unreachable'));
    const big = await request(app)
      .post('/x')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ a: 'x'.repeat(20_000) }));
    expect(big.status).toBe(413);
    expect(big.body).toEqual({ error: 'payload_too_large' });

    const bad = await request(app).post('/x').set('Content-Type', 'application/json').send('{"a":');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'invalid_json' });
  });

  it('hides unexpected errors and logs only their code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = 'select * from users where password_hash = $argon2id$secret';
    const res = await request(
      appThrowing(Object.assign(new Error(secret), { code: '42P01' })),
    ).post('/x');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'internal_error' });
    expect(res.text).not.toContain('select');
    expect(console.error).toHaveBeenCalledWith('Unhandled request error (42P01).');
    expect(JSON.stringify(console.error.mock.calls)).not.toContain(secret);
  });
});
