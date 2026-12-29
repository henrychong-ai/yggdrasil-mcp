/**
 * Child process for plan-storage.test.ts, shutdown.test.ts and failed-saves.test.ts: another
 * server sharing one plans directory.
 *
 *   node index-worker.mjs save <prefix> <count>   save <count> index entries at once
 *   node index-worker.mjs hold                    take the index lock and keep it
 *   node index-worker.mjs steps                   say "ready", read a JSON array of deep_planning calls
 *                                                 from stdin, make them, and print the answers
 *   node index-worker.mjs steps meet <file>       the same, but wait before the first write: make
 *                                                 <file>.<process ID>, and go on once <file> is there
 *   node index-worker.mjs steps die <n>           the same, but die in the middle of the <n>th new file
 *   node index-worker.mjs server                  the whole server
 *
 * The plans directory comes from YGGDRASIL_PLANS_DIR. Node strips the TypeScript types itself;
 * the hook only maps the sources' own `./x.js` imports to the `.ts` files, so no build is needed.
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isSource = specifier.startsWith('.') && !context.parentURL?.includes('/node_modules/');
    return nextResolve(isSource ? specifier.replace(/\.js$/, '.ts') : specifier, context);
  },
});

const [mode, prefix, count] = process.argv.slice(2); // In mode "steps": what to do, and its value.
const plansDir = process.env['YGGDRASIL_PLANS_DIR'];
if (!plansDir) throw new Error('YGGDRASIL_PLANS_DIR is not set');

/** Replace a function of node:fs/promises for all modules. Call before they are imported. */
function replace(name, makeReplacement) {
  fs[name] = makeReplacement(fs[name].bind(fs));
  syncBuiltinESMExports();
}

if (mode === 'steps' && prefix === 'meet') {
  replace('mkdir', (mkdir) => async (...args) => {
    await fs.writeFile(`${count}.${process.pid}`, '');
    while (!existsSync(count)) await sleep(2);
    return mkdir(...args);
  });
} else if (mode === 'steps' && prefix === 'die') {
  let files = 0;
  replace('open', (open) => async (...args) => {
    const file = await open(...args);
    if (args[1] === 'wx' && ++files === Number(count)) {
      file.writeFile = async (content) => {
        await file.write(content.slice(0, content.length / 2));
        process.kill(process.pid, 'SIGKILL');
        await sleep(10_000);
      };
    }
    return file;
  });
}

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
} else if (mode === 'steps') {
  const { DeepPlanningServer } = await import('../../planning.ts');
  const server = new DeepPlanningServer();
  console.log('ready');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const answers = [];
  for (const args of JSON.parse(input)) {
    const { content } = await server.processPlanningStep(args);
    answers.push(JSON.parse(content[0].text));
  }
  console.log(JSON.stringify(answers));
} else if (mode === 'server') {
  await import('../../index.ts');
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
