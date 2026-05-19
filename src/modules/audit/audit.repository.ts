import { PoolClient } from 'pg';
import { pool } from '../../db/pool';

type QueryExecutor = Pick<PoolClient, 'query'>;

export type AuditLogInput = {
  orderId: number;
  previousStatus: string | null;
  newStatus: string;
  source: string;
  externalReference?: string | null;
};

export async function createAuditLog(input: AuditLogInput, executor: QueryExecutor = pool): Promise<void> {
  await executor.query(
    `INSERT INTO audit_logs (order_id, previous_status, new_status, source, external_reference)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.orderId, input.previousStatus, input.newStatus, input.source, input.externalReference ?? null]
  );
}

export async function recordStatusChange(input: AuditLogInput, executor: QueryExecutor = pool): Promise<void> {
  if (input.previousStatus === input.newStatus) {
    return;
  }
  await createAuditLog(input, executor);
}
