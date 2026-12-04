import { buildApp } from './app';
import { config, configSummary } from './config';
import { startAllAppleMailWatchers } from './connectors/appleMail';
import { migrate } from './db/migrate';
import { pool } from './db/pool';
import { logger } from './lib/logger';
import { startScheduler } from './scheduler';

async function main() {
  // Fail fast with a helpful message if Postgres isn't reachable.
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    logger.fatal(
      `Cannot connect to Postgres at ${configSummary().databaseUrl}: ${(err as Error).message}\n` +
        '  → Is Postgres.app running? Does the database exist? (createdb omvrti)  Run `npm run doctor` for a full check.',
    );
    process.exit(1);
  }
  await migrate((m) => logger.info(`migration ${m}`)); // auto-migrate on boot: one less step to forget

  const app = await buildApp();
  await app.listen({ port: config.PORT, host: '0.0.0.0' });

  for (const w of config.warnings) logger.warn(`⚠️  ${w}`);
  const enabled = Object.entries(config.providers).filter(([, v]) => v).map(([k]) => k);
  logger.info(`🚀 API ready at http://localhost:${config.PORT}   (public: ${config.publicUrl})`);
  logger.info(`   Live providers: ${enabled.join(', ')} · others run in demo mode`);
  if (config.debugRoutes) logger.info(`🔍 Debug dashboard: http://localhost:${config.PORT}/debug`);

  const watchers = await startAllAppleMailWatchers();
  if (watchers) logger.info(`Starting ${watchers} Apple Mail IMAP watcher(s)`);
  const timer = startScheduler();

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    clearInterval(timer);
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (err) => logger.error({ err }, 'Unhandled promise rejection'));

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start');
  process.exit(1);
});
