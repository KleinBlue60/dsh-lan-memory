import path from 'node:path';
import { MasterServer } from './server.js';

const baseData = process.env.MASTER_DATA_DIR ?? path.resolve(process.cwd(), 'data');
const adminToken = process.env.MASTER_ADMIN_TOKEN?.trim() ?? '';
if (!adminToken || adminToken === 'change-me-admin-token' || adminToken === 'dev-admin-token') {
  console.error(
    '[mem-master] FATAL: MASTER_ADMIN_TOKEN environment variable must be set to a strong secret token (refusing insecure default).'
  );
  process.exit(1);
}

const server = new MasterServer({
  masterId: process.env.MASTER_ID ?? 'nas-dxp4800-plus',
  host: process.env.MASTER_HOST ?? '0.0.0.0',
  port: Number(process.env.MASTER_PORT ?? 7788),
  adminToken,
  nvmeDir: process.env.MASTER_NVME_DIR ?? path.join(baseData, 'nvme'),
  rawDir: process.env.MASTER_RAW_DIR ?? path.join(baseData, 'raw'),
  stagingDir: process.env.MASTER_STAGING_DIR ?? path.join(baseData, 'staging'),
  publishedDir:
    process.env.MASTER_PUBLISHED_DIR ?? path.join(baseData, 'published'),
});

await server.start();
console.log(
  `[mem-master] Running at ${server.url} (masterId=${server.config.masterId})`
);
console.log(`[mem-master] Review Console: ${server.url}/review`);

const shutdown = async () => {
  console.log('[mem-master] Shutting down gracefully...');
  await server.stop();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
