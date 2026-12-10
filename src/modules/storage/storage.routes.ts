import { Router, type NextFunction, type Response } from 'express';
import type { AuthenticatedRequest } from '../../middleware/auth.middleware.ts';
import { hasPermission } from '../../middleware/access-control.ts';
import { AuditService } from '../../services/audit.service.ts';
import { migrateLegacyPostgresBlobs } from '../../db/migrations/migrate-pg-media-to-gcs.ts';
import { runDailyMediaRetentionSweep } from './media-retention.service.ts';
import {
  getAdminStorageMetrics,
  getStorageUploadStatus,
  invalidateStorageStatusCache,
} from './storage-monitor.service.ts';

const router = Router();

function requireAdminRole(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: 'Usuário não autenticado.' });
  }
  if (req.user.role !== 'ADMIN' || !hasPermission(req.user.role, 'accounts:manage')) {
    return res.status(403).json({ error: 'Acesso restrito a administradores.' });
  }
  return next();
}

// Authenticated users check upload capacity so the UI can warn & disable media in degraded mode.
router.get('/storage/status', async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const status = await getStorageUploadStatus();
    return res.json(status);
  } catch (error) {
    console.error('Failed to read storage status:', error);
    return res.status(500).json({ error: 'Não foi possível verificar a capacidade de armazenamento.' });
  }
});

// Admin-only dashboard metrics: Cloud SQL disk usage, 7-day growth, estimated days remaining, and retention logs.
router.get('/admin/storage', requireAdminRole, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const metrics = await getAdminStorageMetrics();
    return res.json(metrics);
  } catch (error) {
    console.error('Failed to read admin storage metrics:', error);
    return res.status(500).json({ error: 'Não foi possível carregar os indicadores de armazenamento.' });
  }
});

// Admin-only manual trigger for the daily retention policy sweep.
router.post('/admin/storage/retention/run', requireAdminRole, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await runDailyMediaRetentionSweep(new Date(), {
      userId: req.user?.uid,
      userEmail: req.user?.email || req.user?.loginName || undefined,
    });
    await AuditService.record({
      userId: req.user?.uid,
      userEmail: req.user?.email || req.user?.loginName || undefined,
      action: 'ADMIN_RETENTION_SWEEP',
      entity: 'STORAGE_CAPACITY',
      details: { ...result },
    }, req);
    return res.json(result);
  } catch (error) {
    console.error('Manual retention sweep failed:', error);
    return res.status(500).json({ error: 'Não foi possível executar a rotina de retenção de mídia.' });
  }
});

// Admin-only migration to evacuate any legacy blobs from private_media_objects into GCS/local storage.
router.post('/admin/storage/migrate-legacy', requireAdminRole, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await migrateLegacyPostgresBlobs(500);
    invalidateStorageStatusCache();
    await AuditService.record({
      userId: req.user?.uid,
      userEmail: req.user?.email || req.user?.loginName || undefined,
      action: 'MIGRATE_LEGACY_MEDIA_BLOBS',
      entity: 'STORAGE_CAPACITY',
      details: { ...result },
    }, req);
    return res.json(result);
  } catch (error) {
    console.error('Legacy PG blob migration failed:', error);
    return res.status(500).json({ error: 'Não foi possível migrar os anexos legados do banco.' });
  }
});

export default router;
