'use strict';

const { getDb } = require('../db');

/**
 * Append an immutable entry to the audit_logs table.
 * Must be called inside the same transaction as the audited operation
 * whenever atomicity matters.
 */
function logAudit({ action, entityType, entityId = null, summary, details = null }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (action, entity_type, entity_id, summary, details_json)
     VALUES (@action, @entityType, @entityId, @summary, @detailsJson)`
  ).run({
    action,
    entityType,
    entityId,
    summary,
    detailsJson: details ? JSON.stringify(details) : null,
  });
}

function listAuditLogs({ startDate = null, endDate = null, action = null, entityType = null, search = null, limit = 200 } = {}) {
  const db = getDb();
  const clauses = [];
  const params = { limit: Math.min(Math.max(Number(limit) || 200, 1), 1000) };

  if (startDate) {
    clauses.push('created_at >= @startDate');
    params.startDate = startDate;
  }
  if (endDate) {
    clauses.push('created_at <= @endDate');
    params.endDate = endDate;
  }
  if (action) {
    clauses.push('action = @action');
    params.action = action;
  }
  if (entityType) {
    clauses.push('entity_type = @entityType');
    params.entityType = entityType;
  }
  if (search && String(search).trim()) {
    clauses.push('(summary LIKE @search OR action LIKE @search)');
    params.search = `%${String(search).trim()}%`;
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db
    .prepare(
      `SELECT id, action, entity_type, entity_id, summary, details_json, created_at
       FROM audit_logs
       ${where}
       ORDER BY id DESC
       LIMIT @limit`
    )
    .all(params);
}

module.exports = { logAudit, listAuditLogs };
