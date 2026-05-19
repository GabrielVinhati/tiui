import { pool } from '../../db/pool';
import { recordStatusChange } from '../audit/audit.repository';
import { insertPayment } from '../payments/payments.repository';
import {
  Order,
  OrderStatus,
  getOrderById,
  listOrders,
  lockOrderById,
  updateOrderPayment,
} from './orders.repository';

const PAYABLE_STATUSES: ReadonlyArray<OrderStatus> = ['pending', 'in_route', 'delivered'];

export class OrderNotPayableError extends Error {
  constructor(
    public readonly orderId: number,
    public readonly currentStatus: OrderStatus,
    public readonly reason: 'cancelled' | 'already_paid' | 'invalid_status'
  ) {
    super(`Order ${orderId} cannot be paid (status=${currentStatus}, reason=${reason})`);
    this.name = 'OrderNotPayableError';
  }
}

function resolveNotPayableReason(status: OrderStatus): 'cancelled' | 'already_paid' | 'invalid_status' {
  if (status === 'cancelled') return 'cancelled';
  if (status === 'paid') return 'already_paid';
  return 'invalid_status';
}

export async function listOrdersService(filters: {
  status?: string;
  from?: string;
  to?: string;
  page: number;
  limit: number;
}) {
  return listOrders(filters);
}

export async function getOrderByIdService(id: number) {
  return getOrderById(id);
}

export async function payOrderService(id: number, amount: number, source: 'manual'): Promise<Order | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const order = await lockOrderById(client, id);
    if (!order) {
      await client.query('ROLLBACK');
      return null;
    }

    if (!PAYABLE_STATUSES.includes(order.status)) {
      await client.query('ROLLBACK');
      throw new OrderNotPayableError(order.id, order.status, resolveNotPayableReason(order.status));
    }

    const nextPaidAmount = order.paid_amount + amount;
    const nextStatus: OrderStatus | undefined =
      nextPaidAmount >= order.total_amount ? 'paid' : undefined;

    const updated = await updateOrderPayment(order.id, amount, nextStatus, client);
    await insertPayment({ orderId: order.id, amount, source }, client);

    if (nextStatus && nextStatus !== order.status) {
      await recordStatusChange(
        {
          orderId: order.id,
          previousStatus: order.status,
          newStatus: nextStatus,
          source,
        },
        client
      );
    }

    await client.query('COMMIT');
    return updated;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
