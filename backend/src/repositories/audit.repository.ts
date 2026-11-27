import { pool } from "../config/db";

export async function recordAudit(input: {
  actorUserId?: string;
  action: string;
  entityType: string;
  entityId: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await pool.query(
    `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, new_value)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.actorUserId ?? null, input.action, input.entityType, input.entityId, input.details ?? {}]
  );
}
