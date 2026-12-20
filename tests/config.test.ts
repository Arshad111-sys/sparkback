import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, configSchema, loadConfig } from '../src/config.js';
import { connect, emulatorEndpoint } from '../src/firebase.js';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'sparkback-config-'));
  vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', undefined);
  vi.stubEnv('FIRESTORE_EMULATOR_HOST', undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true, force: true });
});

describe('configuration', () => {
  it('loads defaults without a config file', async () => {
    expect(await loadConfig({}, {}, folder)).toMatchObject({
      out: './backups',
      collections: [],
      exclude: [],
    });
  });
  it('honors explicit flags, then SparkBack environment variables, then project config', async () => {
    await writeFile(
      join(folder, CONFIG_FILE),
      JSON.stringify({
        serviceAccount: 'file.json',
        projectId: 'demo-file',
        collections: ['users'],
        exclude: ['counters'],
        out: 'daily',
      }),
    );
    const config = await loadConfig(
      { key: 'flag.json', project: 'demo-flag', collections: ['orders'] },
      {
        SPARKBACK_KEY: 'env.json',
        SPARKBACK_PROJECT_ID: 'demo-env',
        SPARKBACK_EXCLUDE: 'logs, cache',
        SPARKBACK_COLLECTIONS: 'counters',
      },
      folder,
    );
    expect(config).toEqual({
      serviceAccount: 'flag.json',
      projectId: 'demo-flag',
      collections: ['orders'],
      exclude: ['logs', 'cache'],
      out: 'daily',
    });
  });
  it('rejects typos, invalid paths, duplicate IDs, and malformed JSON', async () => {
    for (const contents of [
      '{"collection":["x"]}',
      '{"exclude":["a/b"]}',
      '{"collections":["a","a"]}',
      '{',
    ]) {
      await writeFile(join(folder, CONFIG_FILE), contents);
      await expect(loadConfig({}, {}, folder)).rejects.toThrow(/Invalid/);
    }
  });
});

describe('database targeting', () => {
  it('keeps emulator mode local by default and rejects ambiguous host syntax', async () => {
    expect(emulatorEndpoint(true, {})).toBe('127.0.0.1:8080');
    expect(emulatorEndpoint(false, {})).toBeUndefined();
    for (const host of ['localhost', 'http://localhost:8080', 'host:0', 'x:65536', '']) {
      expect(() => emulatorEndpoint(false, { FIRESTORE_EMULATOR_HOST: host })).toThrow(/host:port/);
    }
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8787');
    const local = await connect(configSchema.parse({ serviceAccount: 'missing.json' }));
    expect(local.projectId).toBe('demo-sparkback');
    expect(local.emulatorHost).toBe('127.0.0.1:8787');
    await local.close();
  });
  it('reports missing files and invalid credentials without printing private material', async () => {
    const serviceAccount = join(folder, 'invalid.json');
    const config = configSchema.parse({ serviceAccount });
    await expect(connect(config)).rejects.toThrow(/Cannot read credentials/);
    await writeFile(serviceAccount, '{not JSON');
    await expect(connect(config)).rejects.toThrow(/Invalid JSON/);
    await writeFile(serviceAccount, '{}');
    await expect(connect(config)).rejects.toThrow(/Invalid service account/);
    await writeFile(
      serviceAccount,
      JSON.stringify({
        project_id: 'my-project',
        client_email: 'user@example.org',
        private_key: 'SECRET',
      }),
    );
    await expect(connect(config)).rejects.toThrow(
      /^Invalid service account private key(?!.*SECRET)/,
    );
    await expect(connect(configSchema.parse({}))).rejects.toThrow(/No Firebase project/);
  });
  it('reads a service account via a path or GOOGLE_APPLICATION_CREDENTIALS without any network requests', async () => {
    const file = join(folder, 'key.json');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await writeFile(
      file,
      JSON.stringify({
        project_id: 'demo-fixture',
        client_email: 'test@example.org',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      }),
      { mode: 0o600 },
    );
    const direct = await connect(configSchema.parse({ serviceAccount: file }));
    expect(direct.projectId).toBe('demo-fixture');
    expect(direct.emulatorHost).toBeUndefined();
    await direct.close();
    vi.stubEnv('GOOGLE_APPLICATION_CREDENTIALS', file);
    const other = await connect(configSchema.parse({ projectId: 'demo-other' }));
    expect(other.projectId).toBe('demo-other');
    await other.close();
  });
});
