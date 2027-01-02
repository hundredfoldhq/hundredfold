import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const serverSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.ts'),
  'utf8',
);

function callIndex(expr: string): number {
  const i = serverSource.indexOf(expr);
  expect(i, `boot call site "${expr}" not found in server.ts — re-assert the GRS-014d boot ordering`).toBeGreaterThan(-1);
  return i;
}

describe('gateway boot ordering', () => {
  it('settles legacy workflow phase rows once, after the stale-session sweep and before the Todo sweeps and listen', () => {
    const stale = callIndex('const recovered = recoverStaleSessions()');
    const settle = callIndex('settleLegacyWorkflowPhaseSessions()');
    const todoSweeps = callIndex('startTodoSweeps(apiContext)');
    const listen = callIndex('server.listen(port, host)');

    expect(settle).toBeGreaterThan(stale);
    expect(settle).toBeLessThan(todoSweeps);
    expect(settle).toBeLessThan(listen);
    expect(serverSource.indexOf('settleLegacyWorkflowPhaseSessions()', settle + 1)).toBe(-1);
  });

  it('records the scheduled runs a restart cut off after the stale-session sweep, before a message can reach their chats', () => {
    const record = callIndex('  recordCutOffCronFires();');

    expect(record).toBeGreaterThan(callIndex('const recovered = recoverStaleSessions()'));
    expect(record).toBeLessThan(callIndex('server.listen(port, host)'));
  });

  it('defers the work-item startup reconcile past server.listen() (perf: accept requests first)', () => {
    const listen = callIndex('server.listen(port, host)');
    const reconcile = callIndex('reconcileWorkItemsOnStartup()');
    // The only invocation of the startup reconcile must run AFTER listen() — it is
    // best-effort + idempotent + covered by the periodic reconciler, so it must not
    // block boot. A refactor that re-adds a pre-listen synchronous call fails here.
    expect(reconcile).toBeGreaterThan(listen);
    expect(serverSource.indexOf('reconcileWorkItemsOnStartup()', reconcile + 1)).toBe(-1);
    // And it is deferred onto a setImmediate tick rather than run inline post-listen.
    const immediate = callIndex('setImmediate(() => {');
    expect(reconcile).toBeGreaterThan(immediate);
  });

  it('starts the yielded FTS backfill only after server.listen()', () => {
    const listen = callIndex('server.listen(port, host)');
    const backfill = callIndex('scheduleFtsBackfill()');

    expect(backfill).toBeGreaterThan(listen);
    expect(serverSource.indexOf('scheduleFtsBackfill()', backfill + 1)).toBe(-1);
  });

  it('defers stranded-partial maintenance until after server.listen()', () => {
    const listen = callIndex('server.listen(port, host)');
    const sweep = callIndex('clearAllPartialMessages()');

    expect(sweep).toBeGreaterThan(listen);
    expect(serverSource.indexOf('clearAllPartialMessages()', sweep + 1)).toBe(-1);
  });

  it('arms the hundredfold MCP attach gate before replaying pending queue items', () => {
    const listen = callIndex('server.listen(port, host)');
    const arm = callIndex('await armHundredfoldAttachGate(currentConfig.mcp');
    const replay = serverSource.indexOf('resumePendingWebQueueItems(apiContext)', arm);

    expect(arm).toBeGreaterThan(listen);
    expect(replay).toBeGreaterThan(-1);
    expect(replay).toBeGreaterThan(arm);
  });

  it('looks for abandoned side sessions once everything else that wakes a session has run, and before the resume marks are taken', () => {
    const sweep = callIndex('  failAbandonedSideSessions();');
    const arm = callIndex('await armHundredfoldAttachGate(currentConfig.mcp');

    expect(sweep).toBeGreaterThan(callIndex('acknowledgeRestartRequesters(restartRecordGateway)'));
    expect(sweep).toBeGreaterThan(serverSource.indexOf('resumePendingWebQueueItems(apiContext)', arm));
    expect(sweep).toBeGreaterThan(callIndex('await recoverSessionDeliveryStateOnStartup()'));
    expect(sweep).toBeLessThan(callIndex('  resumeRestartInterruptedSessions(restartRecordGateway);'));
  });

  it('tells the attach gate its boot arm is still to come before the Todo sweeps start the dispatch ticker', () => {
    const hold = callIndex('holdForBootAttachArm();');
    const todoSweeps = callIndex('startTodoSweeps(apiContext)');
    const arm = callIndex('await armHundredfoldAttachGate(currentConfig.mcp');

    expect(hold).toBeLessThan(todoSweeps);
    expect(hold).toBeLessThan(arm);
    expect(serverSource.indexOf('holdForBootAttachArm();', hold + 1)).toBe(-1);
  });

  it('lets cron jobs catch up only once the gateway can run a turn, after listen and the resume nudges', () => {
    const ready = callIndex('  schedulerReady(getSessionBySessionKey);');

    expect(ready).toBeGreaterThan(callIndex('server.listen(port, host)'));
    expect(ready).toBeGreaterThan(callIndex('  resumeRestartInterruptedSessions(restartRecordGateway);'));
    expect(serverSource.indexOf('schedulerReady(', ready + 20)).toBe(-1);
  });

  it('stops the cron scheduler before shutdown interrupts sessions and kills engines', () => {
    const stop = callIndex('stopScheduler();');

    expect(stop).toBeLessThan(callIndex('interruptRunningSessionsForShutdown(restartRecordGateway'));
    expect(stop).toBeLessThan(callIndex('interactiveClaudeEngine.killAll()'));
    expect(serverSource.indexOf('stopScheduler();', stop + 1)).toBe(-1);
  });

  it('retries persisted pending callback queues after engines/configuration reload', () => {
    const reloadStart = callIndex('const reloadConfig = (): void =>');
    const reloadEnd = callIndex('apiContext.reloadConfig = reloadConfig');
    const reloadBody = serverSource.slice(reloadStart, reloadEnd);

    expect(reloadBody).toContain('resumePendingWebQueueItems(apiContext)');
  });

});
