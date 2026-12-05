import type { DrizzleDb } from "../db/client";
import { auditLogs } from "@queryjudge/core/db/schema";

export interface AuditEntry {
  tenantId: string;
  /** Omit for tenant-level actions (member management, cron). */
  projectId?: string;
  /** Omit for system actions (cron). */
  userId?: string;
  action: string;
  entity: string;
  entityId?: string;
  /** JSON-serialized into the detail column. NEVER put credentials,
   *  api keys, password hashes, or initial passwords in here. */
  detail?: unknown;
}

/**
 * Best-effort audit write (M8, §11): inserts one audit_logs row AFTER the
 * business write it describes has committed. The audit trail is a side
 * channel — a failure here (D1 hiccup, schema drift) is logged to
 * console.error and swallowed, never propagated into the business path.
 */
export async function auditLog(db: DrizzleDb, entry: AuditEntry): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      id: crypto.randomUUID(),
      tenantId: entry.tenantId,
      projectId: entry.projectId ?? null,
      userId: entry.userId ?? null,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      detail: entry.detail === undefined ? null : JSON.stringify(entry.detail),
      createdAt: new Date(),
    });
  } catch (error) {
    console.error(`audit log write failed (action=${entry.action}):`, error);
  }
}
