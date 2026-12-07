// FB-06: database-backed lifecycle evaluation (migration 016). Starts every Published event
// whose start time has passed. Called by the server every 30 seconds and at startup, and
// before lifecycle-sensitive reads, so the status never depends on a browser timer. Failures
// are logged by code only and retried on the next call.
export const LIFECYCLE_INTERVAL_MS = 30_000;

export async function advanceLifecycle(db) {
  const { rows } = await db().raw('SELECT advance_event_lifecycle() AS started');
  return rows[0].started;
}

export async function advanceLifecycleQuietly(db, logger = console) {
  try {
    return await advanceLifecycle(db);
  } catch (error) {
    logger.warn(`Event lifecycle check failed (${error?.code ?? error?.name ?? 'error'}).`);
    return 0;
  }
}
