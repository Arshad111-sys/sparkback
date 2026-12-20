import { mkdtemp, readFile, writeFile, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { readArchive, saveArchive } from '../src/archive.js';
import { count, documents, parseCollection } from '../src/tree.js';
import { collectionFile, sha256 } from '../src/utils/paths.js';
import { doc, example, root } from './fixtures.js';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'sparkback-archive-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe('backup format', () => {
  it('verifies all files and accounts for every byte including the manifest', async () => {
    const when = new Date('2026-03-31T02:03:04Z');
    const manifest = await saveArchive(folder, 'demo-test', example, true, when);
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      projectId: 'demo-test',
      totalDocuments: 4,
      totalCollections: 4,
      timestamp: when.toISOString(),
    });
    expect(manifest.checksum).toMatch(/^[\da-f]{64}$/);
    const stored = await readArchive(folder);
    expect(stored.roots).toEqual(example);
    expect(stored.manifest).toEqual(manifest);
    const raw = await readFile(join(folder, 'manifest.json'));
    expect(stored.bytes).toBe(raw.length + manifest.collections.reduce((n, c) => n + c.bytes, 0));
    const content = await readFile(join(folder, 'collections', 'users.json'), 'utf8');
    expect(content).toContain('\n  "id": "users"');
    expect(content).toContain('"__subcollections__"');
    expect(Array.from(documents(stored.roots), (e) => e.path)).toEqual([
      'users/alice',
      'users/alice/posts/p1',
      'users/missing/notes/n1',
      'settings/theme',
    ]);
    await expect(saveArchive(folder, 'demo-test', [])).rejects.toThrow(/new or empty/);
    expect((await readArchive(folder)).manifest).toEqual(manifest);
  });
  it('handles an empty database', async () => {
    await saveArchive(folder, 'demo-test', []);
    expect(count((await readArchive(folder)).roots)).toEqual({
      totalCollections: 0,
      totalDocuments: 0,
    });
  });
  it('keeps device names, case-sensitive IDs and path separators out of the local namespace', async () => {
    const names = [
      'con',
      'Users',
      'users',
      '..\\key',
      'nul',
      'é',
      '東京',
      'a'.repeat(1500),
      'like:stream',
    ];
    const entries = names.map((name) => root(name, doc('valid')));
    await saveArchive(folder, 'demo-test', entries);
    expect((await readArchive(folder)).roots).toEqual(entries);
    for (const name of names.filter((s) => s !== 'users'))
      expect(collectionFile(name)).toMatch(/^collections\/@[0-9a-f]{64}\.json$/);
    expect(collectionFile('users')).toBe('collections/users.json');
  });
  it('rejects modified metadata and file bytes', async () => {
    const manifest = await saveArchive(folder, 'demo-test', example);
    const file = join(folder, 'manifest.json');
    await writeFile(file, JSON.stringify({ ...manifest, projectId: 'demo-other' }));
    await expect(readArchive(folder)).rejects.toThrow(/checksum mismatch/i);
    await writeFile(file, JSON.stringify(manifest));
    await appendFile(join(folder, 'collections', 'settings.json'), ' ');
    await expect(readArchive(folder)).rejects.toThrow(/checksum mismatch/i);
  });
  it('rejects a manifest path traversal even when the hash is recomputed', async () => {
    const manifest = await saveArchive(folder, 'demo-test', example);
    const entry = manifest.collections[0];
    if (!entry) throw new Error('Missing fixture');
    entry.file = '../private.json';
    const metadata = { ...manifest, checksum: undefined };
    manifest.checksum = sha256(JSON.stringify(metadata));
    await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest));
    await expect(readArchive(folder)).rejects.toThrow(/Invalid or duplicate collection file/);
  });
  it('rejects missing files, malformed JSON and wrong schema versions', async () => {
    const path = join(folder, 'manifest.json');
    await expect(readArchive(folder)).rejects.toThrow(/Missing/);
    await writeFile(path, '{');
    await expect(readArchive(folder)).rejects.toThrow(/Invalid JSON/);
    await writeFile(path, '{"schemaVersion":42}');
    await expect(readArchive(folder)).rejects.toThrow(/schema version/);
  });
  it('never marks a failed traversal complete', async () => {
    async function* interrupted() {
      yield root('ok', doc('d'));
      throw new Error('Disconnected');
    }
    await expect(saveArchive(folder, 'demo-test', interrupted())).rejects.toThrow('Disconnected');
    await expect(readArchive(folder)).rejects.toThrow('Missing');
  });
  it('rejects duplicate sibling IDs, corrupt fields and path injection', () => {
    for (const invalid of [
      root('r', doc('a'), doc('a')),
      root('r', doc('a', {}, root('sub'), root('sub'))),
      root('r', doc('bad/path')),
      root('r', doc('..')),
      root('r', doc('a', { data: { __type__: 'Bytes', base64: '?' } })),
      root('r', doc('a', { __type__: 'GeoPoint', latitude: 0, longitude: 0 })),
    ])
      expect(() => parseCollection(invalid)).toThrow();
  });
});
