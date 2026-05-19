import { pool } from '../../db/pool';

export async function getDailyCashReport(date: string) {
  const result = await pool.query(
    `SELECT COALESCE(SUM(amount), 0) AS total_cash
     FROM payments
     WHERE DATE(paid_at) = $1`,
    [date]
  );

  return {
    date,
    totalCash: Number(result.rows[0].total_cash),
  };
}
