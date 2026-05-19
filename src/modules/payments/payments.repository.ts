import { PoolClient } from 'pg';
import { pool } from '../../db/pool';

type QueryExecutor = Pick<PoolClient, 'query'>;

export type PaymentSource = 'manual' | 'webhook';

export async function insertPayment(
  input: { orderId: number; amount: number; source: PaymentSource; externalReference?: string | null },
  executor: QueryExecutor = pool
): Promise<void> {
  await executor.query(
    `INSERT INTO payments (order_id, amount, source, external_reference)
     VALUES ($1, $2, $3, $4)`,
    [input.orderId, input.amount, input.source, input.externalReference ?? null]
  );
}

export async function insertWebhookLog(
  input: { provider: string; eventId: string; folio: string; amount: number; payload: unknown },
  executor: QueryExecutor = pool
): Promise<void> {
  await executor.query(
    `INSERT INTO payment_webhook_logs (provider, provider_event_id, folio, amount, payload)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [input.provider, input.eventId, input.folio, input.amount, JSON.stringify(input.payload)]
  );
}

export async function webhookEventExists(
  provider: string,
  eventId: string,
  executor: QueryExecutor = pool
): Promise<boolean> {
  const result = await executor.query(
    'SELECT 1 FROM payment_webhook_logs WHERE provider = $1 AND provider_event_id = $2 LIMIT 1',
    [provider, eventId]
  );
  return result.rowCount !== null && result.rowCount > 0;
}
