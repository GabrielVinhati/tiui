import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app } from '../app';
import { pool } from '../db/pool';
import { seedDatabase } from '../db/seed';

const isoDate = (offsetDays: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

describe('reports API', () => {
  beforeAll(async () => {
    await pool.query('DROP TABLE IF EXISTS payments, audit_logs, payment_webhook_logs, orders CASCADE');
    const migration = fs.readFileSync(path.join(__dirname, '../db/migrations/001_init.sql'), 'utf-8');
    await pool.query(migration);
    await seedDatabase();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('returns daily cash report for valid date', async () => {
    const date = isoDate(0);
    const response = await request(app).get(`/api/reports/daily-cash?date=${date}`);

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('date', date);
    expect(response.body).toHaveProperty('totalCash');
  });

  it('returns the expected total cash for known seeded dates', async () => {
    const today = await request(app).get(`/api/reports/daily-cash?date=${isoDate(0)}`);
    const yesterday = await request(app).get(`/api/reports/daily-cash?date=${isoDate(-1)}`);
    const twoDaysAgo = await request(app).get(`/api/reports/daily-cash?date=${isoDate(-2)}`);

    expect(today.body.totalCash).toBe(710);
    expect(yesterday.body.totalCash).toBe(950);
    expect(twoDaysAgo.body.totalCash).toBe(400);
  });

  it('does not include cancelled orders in daily cash report', async () => {
    const yesterday = isoDate(-1);

    await pool.query(
      `INSERT INTO orders (folio, recipient_name, status, total_amount, paid_amount, created_at, updated_at)
       VALUES ('ORD-2001', 'Marta Soto', 'cancelled', 500, 0, now() - interval '1 day', now() - interval '1 day')`
    );

    const response = await request(app).get(`/api/reports/daily-cash?date=${yesterday}`);
    expect(response.status).toBe(200);
    expect(response.body.totalCash).toBe(950);
  });

  it('returns zero for a date without payments', async () => {
    const response = await request(app).get(`/api/reports/daily-cash?date=2099-12-31`);
    expect(response.status).toBe(200);
    expect(response.body.totalCash).toBe(0);
  });

  it('rejects invalid date format', async () => {
    const response = await request(app).get('/api/reports/daily-cash?date=invalid');
    expect(response.status).toBe(400);
  });

  it('rejects request without date parameter', async () => {
    const response = await request(app).get('/api/reports/daily-cash');
    expect(response.status).toBe(400);
  });

  it('rejects date with wrong separator', async () => {
    const response = await request(app).get('/api/reports/daily-cash?date=2026/05/19');
    expect(response.status).toBe(400);
  });
});
