import path from 'node:path';
import type { LlmService } from '@lan-memory/protocol';
import {
  BudgetGuardedLlmService,
  OpenAICompatibleLlmService,
  formatLocalDate,
} from '@lan-memory/core-kernel';
import {
  MasterServer,
  isTeacherConfigActive,
  type MasterRuntimeConfig,
} from '@lan-memory/master';
import {
  SleepDistiller,
  resolveScheduledSleepDay,
  shouldLockAutoSleepDay,
} from './distiller.js';

const baseData =
  process.env.MASTER_DATA_DIR ?? path.resolve(process.cwd(), 'data');

const adminToken = process.env.MASTER_ADMIN_TOKEN?.trim() ?? '';
if (
  !adminToken ||
  adminToken === 'change-me-admin-token' ||
  adminToken === 'dev-admin-token'
) {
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

// Single persistent SleepDistiller & SQLite-backed BudgetGuardedLlmService so config hot-reloads
// NEVER reset daily Teacher spend or lose the running mutex lock.
const activeDistiller = new SleepDistiller(server);
let guardedTeacher: BudgetGuardedLlmService | null = null;
let activeRuntimeConfig: MasterRuntimeConfig = server.loadRuntimeConfig();

function applyRuntimeConfig(cfg: MasterRuntimeConfig): void {
  activeRuntimeConfig = cfg;
  const activeProfile = cfg.activeTeacherProfileId
    ? (cfg.teacherProfiles ?? []).find(
        (p) => p.id === cfg.activeTeacherProfileId
      )
    : undefined;
  let teacherLlm: LlmService | undefined;
  if (isTeacherConfigActive(cfg)) {
    const rawLlm = new OpenAICompatibleLlmService({
      baseUrl: cfg.teacherApiBaseUrl,
      apiKey: cfg.teacherApiKey,
      defaultModel: cfg.teacherModel || 'gpt-4o-mini',
      inputUsdPerMillion: activeProfile?.inputUsdPerMillion,
      outputUsdPerMillion: activeProfile?.outputUsdPerMillion,
    });
    if (guardedTeacher) {
      guardedTeacher.setInner(rawLlm);
      guardedTeacher.updateLimits({
        maxTokensPerDay: cfg.dailyMaxTeacherTokens,
        maxUsdPerDay: cfg.dailyMaxTeacherUsd,
      });
    } else {
      guardedTeacher = new BudgetGuardedLlmService(
        rawLlm,
        {
          maxTokensPerDay: cfg.dailyMaxTeacherTokens,
          maxUsdPerDay: cfg.dailyMaxTeacherUsd,
        },
        server.sqlite
      );
    }
    teacherLlm = guardedTeacher;
  }
  activeDistiller.setLlm(teacherLlm);
  const profilePrefix = activeProfile?.name ? `${activeProfile.name} · ` : '';
  server.setTeacherProviderLabel(
    teacherLlm
      ? `${profilePrefix}${cfg.teacherModel} (预算 $${cfg.dailyMaxTeacherUsd}/天)`
      : '规则降级模式'
  );
}

applyRuntimeConfig(activeRuntimeConfig);
server.registerConfigReloadHandler((cfg) => {
  applyRuntimeConfig(cfg);
  console.log(
    `[mem-master] Runtime config reloaded: cronHour=${cfg.sleepCronHour}, publishAutoMode=${cfg.publishAutoMode}, teacher=${cfg.teacherApiBaseUrl ? cfg.teacherModel : 'heuristic'}`
  );
});

server.registerSleepRunner((opts) =>
  activeDistiller.runNightlyConsolidation({
    day: opts.day?.trim() || formatLocalDate(),
    force: opts.force,
    reprocess: opts.reprocess,
    // Skip 15s worker flush wait when manually triggered with force=true
    flushWaitMs: opts.force ? 0 : activeRuntimeConfig.sleepFlushWaitMs,
    onProgress: opts.onProgress,
  })
);

await server.start();

console.log(
  `[mem-master] Running at ${server.url} (masterId=${server.config.masterId}, TZ=${process.env.TZ ?? 'system'})`
);
console.log(`[mem-master] Web Dashboard: ${server.url}/`);

let lastAutoSleepRunSlot = '';
const sleepSchedulerTimer = setInterval(async () => {
  const hour = activeRuntimeConfig.sleepCronHour;
  if (hour < 0 || hour > 23) return;
  const now = new Date();
  const todayLocal = formatLocalDate(now);
  const runSlot = `${todayLocal}@${hour}`;
  if (now.getHours() !== hour || lastAutoSleepRunSlot === runSlot) {
    return;
  }
  const targetDay = resolveScheduledSleepDay(now, hour);
  const triggeredAt = new Date().toISOString();
  try {
    const res = await activeDistiller.runNightlyConsolidation({
      day: targetDay,
      flushWaitMs: activeRuntimeConfig.sleepFlushWaitMs,
      onProgress: (ev) => server.emitAdminEvent('sleep_progress', ev),
    });
    if (res.status !== 'already_running') {
      server.recordSleepRun(
        'scheduled',
        { day: targetDay, force: false, reprocess: false },
        res,
        triggeredAt
      );
    }
    if (shouldLockAutoSleepDay(res.status)) {
      lastAutoSleepRunSlot = runSlot;
    }
    console.log(
      `[sleep-distiller] Scheduled run (targetDay=${targetDay}, mode=${res.publishAutoMode ?? activeRuntimeConfig.publishAutoMode}): status=${res.status}, proposals=${res.proposalsCreated.length}, autoPublished=${res.autoPublishedCount ?? 0}${res.autoPublishedRevision ? ` (${res.autoPublishedRevision})` : ''}, pendingReview=${res.pendingReviewCount ?? 0}`
    );
  } catch (err) {
    server.recordSleepRun(
      'scheduled',
      { day: targetDay, force: false, reprocess: false },
      err instanceof Error ? err : new Error(String(err)),
      triggeredAt
    );
    console.error('[sleep-distiller] Scheduled run failed:', err);
  }
}, 60_000);
sleepSchedulerTimer.unref();

const shutdown = async () => {
  console.log('[mem-master] Shutting down gracefully...');
  clearInterval(sleepSchedulerTimer);
  await server.stop();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
