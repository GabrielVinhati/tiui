import request from 'supertest';
import { app } from '../app';
import { pool } from '../db/pool';
import { seedDatabase } from '../db/seed';
import fs from 'node:fs';
import path from 'node:path';

describe('orders API', () => {
  beforeAll(async () => {
    await pool.query('DROP TABLE IF EXISTS payments, audit_logs, payment_webhook_logs, orders CASCADE');
    const migration = fs.readFileSync(path.join(__dirname, '../db/migrations/001_init.sql'), 'utf-8');
    await pool.query(migration);
    await seedDatabase();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('returns health status', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
  });

  it('returns one order by id', async () => {
    const response = await request(app).get('/api/orders/1');
    expect(response.status).toBe(200);
    expect(response.body.folio).toBe('ORD-1001');
  });

  it('returns 404 for an order that does not exist', async () => {
    const response = await request(app).get('/api/orders/999');
    expect(response.status).toBe(404);
  });

  it('returns 400 for a non numeric id', async () => {
    const response = await request(app).get('/api/orders/abc');
    expect(response.status).toBe(400);
  });

  it('allows payment update', async () => {
    const response = await request(app).patch('/api/orders/1/pay').send({ amount: 100, source: 'manual' });
    expect(response.status).toBe(200);
    expect(response.body.paid_amount).toBe(100);
  });

  it('does not allow paying a cancelled order', async () => {
    const response = await request(app).patch('/api/orders/4/pay').send({ amount: 100, source: 'manual' });
    expect(response.status).toBe(409);
    expect(response.body.reason).toBe('cancelled');
    expect(response.body.currentStatus).toBe('cancelled');

    const order = await pool.query('SELECT paid_amount, status FROM orders WHERE id = $1', [4]);
    expect(Number(order.rows[0].paid_amount)).toBe(0);
    expect(order.rows[0].status).toBe('cancelled');
  });

  it('does not allow paying an already paid order', async () => {
    const response = await request(app).patch('/api/orders/6/pay').send({ amount: 100, source: 'manual' });
    expect(response.status).toBe(409);
    expect(response.body.reason).toBe('already_paid');
  });

  it('rejects payment with negative amount', async () => {
    const response = await request(app).patch('/api/orders/1/pay').send({ amount: -50, source: 'manual' });
    expect(response.status).toBe(400);
  });

  it('rejects payment with zero amount', async () => {
    const response = await request(app).patch('/api/orders/1/pay').send({ amount: 0, source: 'manual' });
    expect(response.status).toBe(400);
  });

  it('rejects payment with unknown source', async () => {
    const response = await request(app).patch('/api/orders/1/pay').send({ amount: 100, source: 'card' });
    expect(response.status).toBe(400);
  });

  it('rejects payment with empty body', async () => {
    const response = await request(app).patch('/api/orders/1/pay').send({});
    expect(response.status).toBe(400);
  });

  it('returns 404 when paying an order that does not exist', async () => {
    const response = await request(app).patch('/api/orders/999/pay').send({ amount: 100, source: 'manual' });
    expect(response.status).toBe(404);
  });

  it('handles orders with null recipient_name', async () => {
    const response = await request(app).get('/api/orders/5');
    expect(response.status).toBe(200);
    expect(response.body.folio).toBe('ORD-1005');
    expect(response.body.recipient_name).toBeNull();
  });

  it('records audit log and payment row when an order transitions to paid', async () => {
    const response = await request(app).patch('/api/orders/7/pay').send({ amount: 430, source: 'manual' });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('paid');

    const audit = await pool.query(
      `SELECT previous_status, new_status, source
       FROM audit_logs
       WHERE order_id = $1 AND source = 'manual'
       ORDER BY id DESC LIMIT 1`,
      [7]
    );
    expect(audit.rows[0]).toMatchObject({
      previous_status: 'in_route',
      new_status: 'paid',
      source: 'manual',
    });

    const payment = await pool.query(
      `SELECT amount, source FROM payments WHERE order_id = $1 AND source = 'manual'`,
      [7]
    );
    expect(payment.rows.map((r) => Number(r.amount))).toContain(430);
  });

  it('does not write audit log when payment does not change status', async () => {
    const before = await pool.query(`SELECT count(*)::int AS c FROM audit_logs WHERE order_id = 1`);
    const response = await request(app).patch('/api/orders/1/pay').send({ amount: 50, source: 'manual' });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('pending');

    const after = await pool.query(`SELECT count(*)::int AS c FROM audit_logs WHERE order_id = 1`);
    expect(after.rows[0].c).toBe(before.rows[0].c);
  });

  it('applies status filter correctly when combined with date filters', async () => {
    const response = await request(app).get(
      '/api/orders?status=paid&from=2020-01-01&to=2999-01-01'
    );
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data)).toBe(true);
    expect(response.body.data.length).toBeGreaterThan(0);
    expect(response.body.data.every((o: any) => o.status === 'paid')).toBe(true);
  });

  it('rejects invalid status in list filter', async () => {
    const response = await request(app).get('/api/orders?status=unknown');
    expect(response.status).toBe(400);
  });

  it('rejects negative page in list filter', async () => {
    const response = await request(app).get('/api/orders?page=-1');
    expect(response.status).toBe(400);
  });

  it('rejects limit over the upper bound', async () => {
    const response = await request(app).get('/api/orders?limit=500');
    expect(response.status).toBe(400);
  });
});
