import { parentPort, workerData } from 'node:worker_threads';
import { createVeneraRuntime } from './venera-runtime.mjs';
import { probeComicSource } from './comic-source-checks.mjs';

try {
  const result = await probeComicSource(workerData, {
    createRuntime: source => createVeneraRuntime({ id: source.id, name: source.name, config: { script: source.script } }),
  });
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: String(error?.message || error) });
}
