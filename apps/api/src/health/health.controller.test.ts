import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HealthController } from './health.controller.js';
import { configureApp } from '../bootstrap.js';

describe('GET /health', () => {
  it('returns ok', async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [HealthController] }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
    await app.close();
  });
});
