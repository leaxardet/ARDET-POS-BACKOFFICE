import { Router } from 'express';
import { getDb } from '../../db/database.ts';
import { requireAuth, requirePermission } from '../authMiddleware.ts';

export const auditRouter = Router();

auditRouter.use(requireAuth);

const SORT_COLUMN_MAP: Record<string, string> = {
  created_at: 'id',
  actor_name: 'LOWER(actor_name)',
  action: 'action',
  entity_type: 'entity_type',
};

auditRouter.get('/', requirePermission('audit.view'), (req, res) => {
  try {
    const db = getDb();
    const search = typeof req.query['search'] === 'string' ? req.query['search'].trim() : '';
    const entityType = typeof req.query['entityType'] === 'string' ? req.query['entityType'].trim() : '';

    const pageParam = Number(req.query['page'] ?? 1);
    const pageSizeParam = Number(req.query['pageSize'] ?? req.query['limit'] ?? 20);
    const page = Number.isInteger(pageParam) && pageParam >= 1 ? pageParam : 1;
    const pageSize =
      Number.isInteger(pageSizeParam) && pageSizeParam >= 1 && pageSizeParam <= 100 ? pageSizeParam : 20;

    const sortByKey = typeof req.query['sortBy'] === 'string' ? req.query['sortBy'] : 'created_at';
    const sortColumn = SORT_COLUMN_MAP[sortByKey] ?? 'id';
    const sortDir = req.query['sortDir'] === 'asc' ? 'ASC' : 'DESC';
    const orderByClause =
      sortColumn === 'id' ? `ORDER BY id ${sortDir}` : `ORDER BY ${sortColumn} ${sortDir}, id DESC`;

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      conditions.push('(LOWER(actor_name) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(action) LIKE ?)');
      const pattern = `%${search.toLowerCase()}%`;
      params.push(pattern, pattern, pattern);
    }

    if (entityType && entityType !== 'all') {
      conditions.push('entity_type = ?');
      params.push(entityType);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const totalCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereClause}`).get(...params) as { cnt: number }
    ).cnt;

    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const sql = `
      SELECT id, actor_id, actor_name, actor_role, action, entity_type, entity_id,
             summary, before_json, after_json, created_at
      FROM audit_logs
      ${whereClause}
      ${orderByClause}
      LIMIT ? OFFSET ?
    `;

    const rows = db.prepare(sql).all(...params, pageSize, offset) as Array<{
      id: number;
      actor_id: number | null;
      actor_name: string;
      actor_role: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      summary: string;
      before_json: string | null;
      after_json: string | null;
      created_at: string;
    }>;

    const safeParseJson = (raw: string | null): unknown => {
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };

    res.json({
      logs: rows.map((r) => ({
        id: r.id,
        actorId: r.actor_id,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        summary: r.summary,
        before: safeParseJson(r.before_json),
        after: safeParseJson(r.after_json),
        createdAt: r.created_at,
      })),
      totalCount,
      page: safePage,
      pageSize,
      totalPages,
    });
  } catch (error) {
    console.error('Failed to query audit logs:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat audit.' });
  }
});
