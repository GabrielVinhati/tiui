import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app } from '../app';
import { pool } from '../db/pool';
import { seedDatabase } from '../db/seed';

describe('payments API', () => {
  beforeAll(async () => {
    await pool.query('DROP TABLE IF EXISTS payments, audit_logs, payment_webhook_logs, orders CASCADE');
    const migration = fs.readFileSync(path.join(__dirname, '../db/migrations/001_init.sql'), 'utf-8');
    await pool.query(migration);
    await seedDatabase();
  });

  afterAll(async () => {
    await pool.end();
  });

  it('accepts paycash webhook', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-101',
      folio: 'ORD-1002',
      amount: 200,
      paidAt: new Date().toISOString(),
    });

    expect(response.status).toBe(202);
    expect(response.body.applied).toBe(true);

    const payment = await pool.query(
      `SELECT amount, source, external_reference
       FROM payments
       JOIN orders ON orders.id = payments.order_id
       WHERE orders.folio = 'ORD-1002' AND payments.source = 'webhook'`
    );
    expect(payment.rows.length).toBe(1);
    expect(Number(payment.rows[0].amount)).toBe(200);
    expect(payment.rows[0].external_reference).toBe('evt-101');
  });

  it('does not process the same webhook event twice', async () => {
    const eventId = 'evt-102';

    const first = await request(app).post('/api/webhooks/paycash').send({
      eventId,
      folio: 'ORD-1002',
      amount: 100,
      paidAt: new Date().toISOString(),
    });
    expect(first.status).toBe(202);
    expect(first.body.applied).toBe(true);

    const second = await request(app).post('/api/webhooks/paycash').send({
      eventId,
      folio: 'ORD-1002',
      amount: 100,
      paidAt: new Date().toISOString(),
    });
    expect(second.status).toBe(202);
    expect(second.body.applied).toBe(false);
    expect(second.body.reason).toBe('duplicate');

    const logs = await pool.query(
      `SELECT count(*)::int AS c FROM payment_webhook_logs WHERE provider_event_id = $1`,
      [eventId]
    );
    expect(logs.rows[0].c).toBe(1);

    const payments = await pool.query(
      `SELECT count(*)::int AS c FROM payments WHERE external_reference = $1`,
      [eventId]
    );
    expect(payments.rows[0].c).toBe(1);
  });

  it('does not apply payment to cancelled orders from webhook', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-103',
      folio: 'ORD-1004',
      amount: 300,
      paidAt: new Date().toISOString(),
    });

    expect(response.status).toBe(202);
    expect(response.body.applied).toBe(false);
    expect(response.body.reason).toBe('order_not_payable');
    expect(response.body.status).toBe('cancelled');

    const order = await pool.query(`SELECT paid_amount, status FROM orders WHERE folio = 'ORD-1004'`);
    expect(Number(order.rows[0].paid_amount)).toBe(0);
    expect(order.rows[0].status).toBe('cancelled');
  });

  it('does not apply payment to already paid orders from webhook', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-104',
      folio: 'ORD-1006',
      amount: 100,
      paidAt: new Date().toISOString(),
    });

    expect(response.status).toBe(202);
    expect(response.body.applied).toBe(false);
    expect(response.body.reason).toBe('order_not_payable');
    expect(response.body.status).toBe('paid');
  });

  it('writes an audit log entry when a webhook transitions an order to paid', async () => {
    const eventId = 'evt-105';
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId,
      folio: 'ORD-1007',
      amount: 430,
      paidAt: new Date().toISOString(),
    });
    expect(response.status).toBe(202);
    expect(response.body.applied).toBe(true);

    const audit = await pool.query(
      `SELECT a.previous_status, a.new_status, a.source, a.external_reference
       FROM audit_logs a
       JOIN orders o ON o.id = a.order_id
       WHERE o.folio = 'ORD-1007' AND a.source = 'webhook'
       ORDER BY a.id DESC LIMIT 1`
    );
    expect(audit.rows[0]).toMatchObject({
      previous_status: 'in_route',
      new_status: 'paid',
      source: 'webhook',
      external_reference: eventId,
    });
  });

  it('returns order_not_found for unknown folio', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-106',
      folio: 'ORD-9999',
      amount: 50,
      paidAt: new Date().toISOString(),
    });
    expect(response.status).toBe(202);
    expect(response.body.applied).toBe(false);
    expect(response.body.reason).toBe('order_not_found');
  });

  it('rejects webhook with missing fields', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      folio: 'ORD-1002',
      amount: 100,
    });
    expect(response.status).toBe(400);
  });

  it('rejects webhook with negative amount', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-107',
      folio: 'ORD-1002',
      amount: -50,
      paidAt: new Date().toISOString(),
    });
    expect(response.status).toBe(400);
  });

  it('rejects webhook with invalid paidAt format', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: 'evt-108',
      folio: 'ORD-1002',
      amount: 100,
      paidAt: 'not-a-date',
    });
    expect(response.status).toBe(400);
  });

  it('rejects webhook with empty eventId', async () => {
    const response = await request(app).post('/api/webhooks/paycash').send({
      eventId: '',
      folio: 'ORD-1002',
      amount: 100,
      paidAt: new Date().toISOString(),
    });
    expect(response.status).toBe(400);
  });
});
