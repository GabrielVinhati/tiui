import { pool } from '../../db/pool';
import { recordStatusChange } from '../audit/audit.repository';
import { OrderStatus, lockOrderByFolio, updateOrderPayment } from '../orders/orders.repository';
import { insertPayment, insertWebhookLog, webhookEventExists } from './payments.repository';

type PaycashPayload = {
  eventId: string;
  folio: string;
  amount: number;
  paidAt: string;
};

type WebhookResult =
  | { applied: true; order: Awaited<ReturnType<typeof updateOrderPayment>> }
  | { applied: false; reason: 'duplicate' | 'order_not_found' | 'order_not_payable'; status?: OrderStatus };

const PAYABLE_STATUSES: ReadonlyArray<OrderStatus> = ['pending', 'in_route', 'delivered'];

const PROVIDER = 'paycash';

export async function processPaycashWebhook(payload: PaycashPayload): Promise<WebhookResult> {
  if (await webhookEventExists(PROVIDER, payload.eventId)) {
    return { applied: false, reason: 'duplicate' };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    try {
      await insertWebhookLog(
        {
          provider: PROVIDER,
          eventId: payload.eventId,
          folio: payload.folio,
          amount: payload.amount,
          payload,
        },
        client
      );
    } catch (error: any) {
      if (error?.code === '23505') {
        await client.query('ROLLBACK');
        return { applied: false, reason: 'duplicate' };
      }
      throw error;
    }

    const order = await lockOrderByFolio(client, payload.folio);
    if (!order) {
      await client.query('ROLLBACK');
      return { applied: false, reason: 'order_not_found' };
    }

    if (!PAYABLE_STATUSES.includes(order.status)) {
      await client.query('ROLLBACK');
      return { applied: false, reason: 'order_not_payable', status: order.status };
    }

    const nextPaidAmount = order.paid_amount + payload.amount;
    const nextStatus: OrderStatus | undefined =
      nextPaidAmount >= order.total_amount ? 'paid' : undefined;

    const updated = await updateOrderPayment(order.id, payload.amount, nextStatus, client);
    await insertPayment(
      { orderId: order.id, amount: payload.amount, source: 'webhook', externalReference: payload.eventId },
      client
    );

    if (nextStatus && nextStatus !== order.status) {
      await recordStatusChange(
        {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: nextStatus,
          source: 'webhook',
          externalReference: payload.eventId,
        },
        client
      );
    }

    await client.query('COMMIT');
    return { applied: true, order: updated };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
