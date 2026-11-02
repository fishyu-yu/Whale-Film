import { parentPort, workerData } from 'node:worker_threads';
import { probeComicSource } from './comic-source-checks.mjs';

try {
  const result = await probeComicSource(workerData);
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ error: String(error?.message || error) });
}
