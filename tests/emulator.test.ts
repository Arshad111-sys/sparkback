import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Firestore, GeoPoint, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { expect, it } from 'vitest';
import { readArchive, saveArchive } from '../src/archive.js';
import { doc, root as collection } from './fixtures.js';

const execute = promisify(execFile);
const binary = resolve('dist/cli.js');

async function localFixture() {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
    throw new Error(
      'Run npm run test:emulator via firebase emulators:exec on loopback. See CONTRIBUTING.md.',
    );
  }
  const projectId = 'demo-sparkback';
  const db = new Firestore({ projectId, host, ssl: false, useBigInt: true });
  const workspace = await mkdtemp(join(tmpdir(), 'sparkback-integration-'));
  const name = 'people-' + randomUUID();
  const cli = async (...args: string[]) => {
    const result = await execute(process.execPath, [binary, ...args], {
      cwd: workspace,
      timeout: 30000,
      env: {
        ...process.env,
        SPARKBACK_PROJECT_ID: projectId,
        SPARKBACK_COLLECTIONS: '',
        SPARKBACK_EXCLUDE: '',
        SPARKBACK_KEY: 'does-not-exist.json',
        NO_COLOR: '1',
      },
    });
    return result.stdout;
  };
  const root = db.collection(name);
  return { db, root, projectId, name, workspace, cli };
}

it('round trips nested Firestore data through the built binary on a local emulator', async () => {
  const { db, root, projectId, name, workspace, cli } = await localFixture();
  const person = root.doc('ada');
  const event = person.collection('activity').doc('login');
  const orphan = root.doc('gone').collection('links').doc('profile');
  const leaf = orphan.collection('audit').doc('latest');
  const data = {
    large: 9223372036854775807n,
    first: 'Ada',
    point: new GeoPoint(51.5, -0.15),
    time: new Timestamp(1730000000, 123456000),
    nil: null,
    items: [{ ref: orphan, blob: Buffer.from([255, 1, 2]) }, true, 'ok'],
    vector: FieldValue.vector([1.5, 2.75]),
    weird: NaN,
  };
  try {
    const seed = db.batch();
    seed.set(person, data);
    seed.set(event, { ok: true });
    seed.set(orphan, { link: person });
    seed.set(leaf, {});
    await seed.commit();

    // Seed a whole double through the wire API to bypass the SDK's integer coercion.
    const endpoint =
      'http://' +
      process.env.FIRESTORE_EMULATOR_HOST +
      '/v1/projects/' +
      projectId +
      '/databases/(default)/documents/' +
      event.path;
    const seeded = await fetch(endpoint, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          whole: { doubleValue: 3 },
          integer: { integerValue: '3' },
          nested: { arrayValue: { values: [{ doubleValue: 4 }] } },
        },
      }),
    });
    expect(seeded.status).toBe(200);
    await seeded.json();
    expect((await event.get()).get('whole')).toBe(3);

    await cli('backup', '--emulator', '--pretty', '-o', 'first', '-c', name);
    const original = await readArchive(join(workspace, 'first'));
    expect(original.manifest).toMatchObject({ projectId, totalCollections: 4, totalDocuments: 4 });
    expect(await cli('inspect', 'first')).toContain('Verified Firestore backup');
    const change = db.batch();
    change.set(person, { extra: 'keep on merge' });
    change.delete(event);
    change.delete(orphan);
    change.delete(leaf);
    await change.commit();
    const preview = await cli('restore', 'first', '--dry-run');
    expect(preview).toMatch(/Documents\s+4/);
    expect((await event.get()).exists).toBe(false);

    const changes = JSON.parse(await cli('diff', 'first', '--live', '--json', '-c', name));
    expect(changes.summary).toEqual({ added: 0, removed: 3, modified: 1 });
    await cli('restore', 'first', '--merge', '--emulator');
    expect((await person.get()).get('extra')).toBe('keep on merge');
    expect((await event.get()).data()).toEqual({ whole: 3, integer: 3n, nested: [4] });
    await cli('restore', 'first');
    const restored = await person.get();
    expect(restored.get('extra')).toBeUndefined();
    expect(restored.get('large')).toBe(9223372036854775807n);
    expect(restored.get('time')).toEqual(data.time);
    expect(restored.get('items')[0].ref.path).toBe(orphan.path);
    expect(restored.get('items')[0].blob).toEqual(Buffer.from([255, 1, 2]));
    expect((await root.doc('gone').get()).exists).toBe(false);
    expect((await leaf.get()).exists).toBe(true);
    await cli('backup', '--out', 'second', '--collections', name);
    const report = JSON.parse(await cli('diff', 'first', 'second', '--json'));
    expect(report).toEqual({ collections: [], summary: { added: 0, removed: 0, modified: 0 } });
  } finally {
    try {
      const cleanup = db.batch();
      for (const ref of [person, event, orphan, leaf]) cleanup.delete(ref);
      await cleanup.commit();
    } finally {
      await db.terminate();
      await rm(workspace, { recursive: true, force: true });
    }
  }
}, 90000);

it('restores 451 documents and compares the result across multiple read and write batches', async () => {
  const { db, root, projectId, name, workspace, cli } = await localFixture();
  const records = Array.from({ length: 451 }, (_, i) => doc('d' + i, { value: 'entry ' + i }));
  try {
    await saveArchive(join(workspace, 'many'), projectId, [collection(name, ...records)]);
    expect(await cli('restore', 'many', '--emulator')).toContain('Restored 451 documents');
    expect((await root.get()).size).toBe(451);
    const report = JSON.parse(await cli('diff', 'many', '--live', '--json', '-c', name));
    expect(report.collections).toEqual([]);
  } finally {
    try {
      const cleanup = db.batch();
      for (const record of records) cleanup.delete(root.doc(record.id));
      await cleanup.commit();
    } finally {
      await db.terminate();
      await rm(workspace, { recursive: true, force: true });
    }
  }
}, 90000);
