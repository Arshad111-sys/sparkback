import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { CONFIG_FILE, configSchema, splitNames } from '../config.js';
import { logger } from '../utils/logger.js';

/** Create a local config exclusively. A piped invocation uses safe, keyless defaults. */
export async function init(): Promise<void> {
  const rl =
    process.stdin.isTTY && process.stdout.isTTY
      ? createInterface({ input: process.stdin, output: process.stdout })
      : undefined;
  const ask = async (prompt: string) => (await rl?.question(prompt))?.trim() ?? '';
  try {
    const serviceAccount = await ask(
      'Service account JSON path (blank for environment credentials) > ',
    );
    const projectId = await ask('Firebase project ID (optional) > ');
    const out = (await ask('Backup directory [./backups] > ')) || './backups';
    const collections = splitNames(
      await ask('Include root collections (comma-separated, blank for all) > '),
    );
    const exclude = splitNames(await ask('Exclude root collections (comma-separated) > '));
    const parsed = configSchema.safeParse({
      serviceAccount: serviceAccount || null,
      projectId: projectId || undefined,
      out,
      collections,
      exclude,
    });
    if (!parsed.success)
      throw new Error('Invalid configuration. Check the project ID and collection names.');
    try {
      await writeFile(CONFIG_FILE, JSON.stringify(parsed.data, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error(`${CONFIG_FILE} already exists. Edit it directly to keep your settings.`, {
          cause: error,
        });
      throw error;
    }
    logger.info('Created ' + CONFIG_FILE);
    logger.warn(
      `Add ${serviceAccount || 'your service account JSON'}, ${out} and ${CONFIG_FILE} to .gitignore. Backups contain plaintext data.`,
    );
  } finally {
    rl?.close();
  }
}
