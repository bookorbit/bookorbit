#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BookOrbitClient } from './api.js';
import { loadConfig, loadEnvFile, type Config } from './config.js';
import { assertInsideRoot } from './paths.js';
import { fetchHighlightsData, writeHighlights } from './render/highlights.js';

function log(config: Config, message: string): void {
  if (!config.quiet) console.log(message);
}

async function main(): Promise<void> {
  loadEnvFile();
  const config = loadConfig(process.argv.slice(2));
  const client = new BookOrbitClient(config.url, config.username, config.password, {
    apiKey: config.apiKey,
    sessionFile: config.sessionFile,
    deviceLabel: config.deviceLabel,
  });

  log(config, config.apiKey ? `→ Connecting to ${config.url} with an API key ...` : `→ Connecting to ${config.url} as ${config.username} ...`);
  try {
    await client.ensureSession();
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  log(config, '✓ Authenticated');

  const outDir = join(config.vaultPath, config.outputDir);
  try {
    await mkdir(config.vaultPath, { recursive: true });
    await assertInsideRoot(config.vaultPath, outDir);
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  log(config, `→ Exporting highlights into ${outDir}`);

  try {
    const data = await fetchHighlightsData(client);
    const indexPath = await writeHighlights(data, outDir, new Date().toISOString(), config.vaultPath, client);
    log(config, `  ✓ ${indexPath}`);
    log(config, `\nDone - ${data.totalHighlights} highlight(s) across ${data.books.length} book(s) written.`);
  } catch (error) {
    console.error(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
