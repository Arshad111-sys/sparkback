import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { namesSchema } from './utils/paths.js';

export const CONFIG_FILE = 'sparkback.config.json';

const pathSchema = z.string().trim().min(1);
export const projectSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'Invalid project ID');
export const configSchema = z.strictObject({
  serviceAccount: pathSchema.nullable().optional(),
  projectId: projectSchema.optional(),
  out: pathSchema.default('./backups'),
  collections: namesSchema.default([]),
  exclude: namesSchema.default([]),
});
export type Config = z.infer<typeof configSchema>;

export interface Options {
  key?: string;
  project?: string;
  collections?: string[];
  exclude?: string[];
  emulator?: boolean;
}

function parseConfig(raw: unknown): Config {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const notes = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`,
    );
    throw new Error('Invalid SparkBack configuration. ' + notes.join('. '));
  }
  return parsed.data;
}

export function splitNames(input: string): string[] {
  return input
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Read project defaults. Explicit command flags take precedence over SPARKBACK_* variables. */
export async function loadConfig(
  flags: Options = {},
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): Promise<Config> {
  const file = resolve(cwd, CONFIG_FILE);
  let content: string | undefined;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Cannot read ${file}. Check file permissions.`, { cause: error });
    }
  }
  let raw: unknown = {};
  if (content !== undefined) {
    try {
      raw = JSON.parse(content.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`Invalid JSON in ${file}. Check quotes and trailing commas.`);
    }
  }
  const fileConfig = parseConfig(raw);
  return parseConfig({
    serviceAccount: flags.key ?? env.SPARKBACK_KEY ?? fileConfig.serviceAccount,
    projectId:
      flags.project ??
      env.SPARKBACK_PROJECT_ID ??
      fileConfig.projectId ??
      env.GOOGLE_CLOUD_PROJECT ??
      env.GCLOUD_PROJECT,
    out: env.SPARKBACK_OUT ?? fileConfig.out,
    collections:
      flags.collections ??
      (env.SPARKBACK_COLLECTIONS === undefined
        ? fileConfig.collections
        : splitNames(env.SPARKBACK_COLLECTIONS)),
    exclude:
      flags.exclude ??
      (env.SPARKBACK_EXCLUDE === undefined
        ? fileConfig.exclude
        : splitNames(env.SPARKBACK_EXCLUDE)),
  });
}
