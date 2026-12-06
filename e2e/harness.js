// Test-only entry: exposes the real executor inside an extension page so e2e/run.mjs can drive it.
import { BrowserSession } from '../src/executor.js';

globalThis.makeSession = () => new BrowserSession({ checkPermission: async () => true });
