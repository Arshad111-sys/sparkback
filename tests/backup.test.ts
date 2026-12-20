import { describe, it, expect, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { exportCollections, timestampFolder } from '../src/commands/backup.js';
import { count, documents, type StoredCollection } from '../src/tree.js';
import { doc, root } from './fixtures.js';

/** Represent missing documents in listDocuments and serve reads through getAll. */
function fakeFirestore(roots: StoredCollection[]) {
  function ref(collection: StoredCollection) {
    return {
      id: collection.id,
      path: collection.id,
      listDocuments: async () =>
        collection.documents.map((d) => ({
          id: d.id,
          fields: d.fields,
          listCollections: async () => d.__subcollections__.map(ref),
        })),
    };
  }
  type Reference = Awaited<ReturnType<ReturnType<typeof ref>['listDocuments']>>[number];
  const getAll = vi.fn(async (...refs: Reference[]) =>
    refs.map((r) => ({
      ref: r,
      id: r.id,
      exists: r.fields !== null,
      data: () => r.fields,
    })),
  );
  const db = { listCollections: async () => roots.map(ref), getAll } as unknown as Firestore;
  return { db, getAll };
}

async function collect(generator: AsyncIterable<StoredCollection>) {
  const roots = [];
  for await (const entry of generator) roots.push(entry);
  return roots;
}

describe('recursive exporter', () => {
  it('uses UTC and a filesystem-safe default path', () => {
    expect(timestampFolder(new Date('2026-06-10T10:11:12.999Z'))).toBe('2026-06-10_10-11-12');
  });
  it('filters roots, preserves children even when a root with their name is excluded', async () => {
    const keep = root('users', doc('x', {}, root('logs', doc('audit', { valid: true }))));
    const { db } = fakeFirestore([root('logs', doc('private')), keep, root('other', doc('x'))]);
    const roots = await collect(
      exportCollections(db, { collections: ['logs', 'users'], exclude: ['logs'] }),
    );
    expect(roots).toEqual([keep]);
    expect(count(roots)).toEqual({ totalCollections: 2, totalDocuments: 2 });
    await expect(collect(exportCollections(db, { collections: ['unknown'] }))).rejects.toThrow(
      'not found',
    );
  });
  it('follows multiple missing ancestors without inventing documents', async () => {
    let tree = root('bottom', doc('end', {}));
    for (let i = 0; i < 30; i++) tree = root('c' + i, doc('ghost', null, tree));
    const { db } = fakeFirestore([tree]);
    const result = await collect(exportCollections(db));
    expect(result).toEqual([tree]);
    expect(Array.from(documents(result))).toHaveLength(1);
    expect(count(result).totalCollections).toBe(31);
  });
  it('limits each read and sorts output deterministically', async () => {
    const { db, getAll } = fakeFirestore([
      root('many', ...Array.from({ length: 201 }, (_, i) => doc(String(200 - i)))),
    ]);
    const result = await collect(exportCollections(db));
    expect(getAll.mock.calls.map((c) => c.length)).toEqual([100, 100, 1]);
    expect(result[0]?.documents[0]?.id).toBe('0');
  });
});
