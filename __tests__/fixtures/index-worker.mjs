/**
 * Child process for plan-storage.test.ts: a second server sharing one plans directory.
 *
 *   node index-worker.mjs save <prefix> <count>   save <count> index entries at once
 *   node index-worker.mjs hold                    take the index lock and keep it
 *
 * The plans directory comes from YGGDRASIL_PLANS_DIR. Node strips the TypeScript types itself;
 * the hook only maps the sources' `./x.js` imports to the `.ts` files, so no build is needed.
 */
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isSource = specifier.startsWith('.') && specifier.endsWith('.js');
    return nextResolve(isSource ? specifier.replace(/\.js$/, '.ts') : specifier, context);
  },
});

const [mode, prefix, count] = process.argv.slice(2);
const plansDir = process.env['YGGDRASIL_PLANS_DIR'];
if (!plansDir) throw new Error('YGGDRASIL_PLANS_DIR is not set');

if (mode === 'save') {
  const { PersistenceManager } = await import('../../persistence.ts');
  const pm = new PersistenceManager();
  for (let i = 0; i < Number(count); i++) {
    const sessionId = `dp-${prefix}${i}`;
    await pm.updateIndex(sessionId, {
      problem: `Problem ${sessionId}`,
      createdAt: '2026-02-06T10:00:00.000Z',
      finalizedAt: null,
      selectedBranch: null,
      phase: 'init',
      filePaths: { jsonl: `${sessionId}.jsonl`, markdown: null },
    });
  }
} else if (mode === 'hold') {
  const { withIndexLock } = await import('../../index-lock.ts');
  await withIndexLock(plansDir, 5000, async () => {
    console.log('held');
    await new Promise((resolve) => {
      process.stdin.once('data', resolve);
    });
  });
  process.exit(0);
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
