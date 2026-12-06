// Builds the unpacked extension into dist/.
// Keys in .env become the extension's default keys. They are written into dist/sidepanel.js
// in plain text, so never share or publish a dist/ built with your .env.
import { build } from 'esbuild';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseEnv } from 'node:util';

const root = import.meta.dirname;
const STATIC_FILES = ['manifest.json', 'src/background.js', 'src/sidepanel.html'];

/** Only the .env file is read, never the shell environment, so stray variables don't end up in the bundle. */
export async function readKeys() {
  const text = await readFile(path.join(root, '.env'), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const env = parseEnv(text);
  return {
    cerebrasKey: env.CEREBRAS_API_KEY?.trim() ?? '',
    geminiKey: env.GEMINI_API_KEY?.trim() ?? '',
    anthropicKey: env.ANTHROPIC_API_KEY?.trim() ?? '',
  };
}

export async function buildExtension({ outdir = path.join(root, 'dist'), keys } = {}) {
  const buildKeys = keys ?? (await readKeys());
  await build({
    entryPoints: [path.join(root, 'src/sidepanel.js')],
    bundle: true,
    format: 'esm',
    target: 'chrome130',
    outfile: path.join(outdir, 'sidepanel.js'),
    define: {
      'BUILD_ENV.cerebrasKey': JSON.stringify(buildKeys.cerebrasKey ?? ''),
      'BUILD_ENV.geminiKey': JSON.stringify(buildKeys.geminiKey),
      'BUILD_ENV.anthropicKey': JSON.stringify(buildKeys.anthropicKey),
    },
    logLevel: 'error',
  });
  await Promise.all(STATIC_FILES.map((file) => cp(path.join(root, file), path.join(outdir, path.basename(file)))));
  return buildKeys;
}

if (import.meta.main) {
  const keys = await buildExtension();
  const found = [keys.cerebrasKey && 'CEREBRAS_API_KEY', keys.geminiKey && 'GEMINI_API_KEY', keys.anthropicKey && 'ANTHROPIC_API_KEY'].filter(Boolean);
  console.log(`Built dist/. ${found.length ? `Keys from .env: ${found.join(', ')}.` : 'No keys in .env; add one in the extension Settings.'}`);
}
