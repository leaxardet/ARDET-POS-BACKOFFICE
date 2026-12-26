import type { DatabaseSync } from 'node:sqlite';

export interface AuditEntryInput {
  actorId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  summary: string;
  before?: unknown;
  after?: unknown;
}

export function recordAuditLog(db: DatabaseSync, entry: AuditEntryInput): number {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO audit_logs (
      actor_id, actor_name, actor_role, action, entity_type, entity_id,
      summary, before_json, after_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const info = stmt.run(
    entry.actorId,
    entry.actorName,
    entry.actorRole,
    entry.action,
    entry.entityType,
    entry.entityId !== undefined && entry.entityId !== null ? String(entry.entityId) : null,
    entry.summary,
    entry.before !== undefined ? JSON.stringify(entry.before) : null,
    entry.after !== undefined ? JSON.stringify(entry.after) : null,
    now,
  );

  return Number(info.lastInsertRowid);
}
