import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { CollectionReference, Firestore } from 'firebase-admin/firestore';
import { saveArchive } from '../archive.js';
import { loadConfig, type Options } from '../config.js';
import { connect } from '../firebase.js';
import { serialize, validateFields } from '../serializer.js';
import type { StoredCollection, StoredDocument } from '../tree.js';
import { logger, withSpinner, type Progress } from '../utils/logger.js';
import { selected, type Selection } from '../utils/paths.js';

const READ_CHUNK = 100;
const LIST_CONCURRENCY = 8;
function byId(a: { id: string }, b: { id: string }) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * listDocuments includes missing parents that a query would silently omit.
 * Group getAll reads and limit concurrent subcollection discovery at each level.
 */
export async function* exportCollections(
  db: Firestore,
  selection: Selection = {},
  update: Progress = () => {},
  requireSelected = true,
): AsyncGenerator<StoredCollection> {
  const roots = (await db.listCollections())
    .filter((root) => selected(root.id, selection))
    .sort(byId);
  if (requireSelected && selection.collections?.length) {
    const missing = selection.collections.filter(
      (id) => selected(id, selection) && !roots.some((r) => r.id === id),
    );
    if (missing.length) throw new Error('Root collections not found: ' + missing.join(', '));
    if (!roots.length) throw new Error('The collection filters exclude every requested root.');
  }
  let processed = 0;
  async function read(ref: CollectionReference): Promise<StoredCollection> {
    const references = (await ref.listDocuments()).sort(byId);
    const documents: StoredDocument[] = [];
    for (let offset = 0; offset < references.length; offset += READ_CHUNK) {
      const snapshots = await db.getAll(...references.slice(offset, offset + READ_CHUNK));
      for (let index = 0; index < snapshots.length; index += LIST_CONCURRENCY) {
        const group = snapshots.slice(index, index + LIST_CONCURRENCY);
        const results = await Promise.all(
          group.map(async (snapshot) => ({
            snapshot,
            children: (await snapshot.ref.listCollections()).sort(byId),
          })),
        );
        for (const { snapshot, children } of results) {
          const fields = snapshot.exists ? serialize(snapshot.data(), true) : null;
          if (fields !== null) {
            validateFields(fields);
            processed++;
          }
          const doc: StoredDocument = { id: snapshot.id, fields, __subcollections__: [] };
          for (const child of children) doc.__subcollections__.push(await read(child));
          if (fields !== null || children.length) documents.push(doc);
        }
        update(`Reading ${ref.path} • ${processed} documents`);
      }
    }
    return { id: ref.id, documents: documents.sort(byId) };
  }
  for (const root of roots) yield await read(root);
}

export function timestampFolder(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', '_').replaceAll(':', '-');
}

/** Export each root separately. An explicit --out always denotes the exact destination. */
export async function backup(options: Options & { out?: string; pretty?: boolean }): Promise<void> {
  const start = performance.now();
  const timestamp = new Date();
  const config = await loadConfig(options);
  const directory = options.out
    ? resolve(options.out)
    : resolve(config.out, timestampFolder(timestamp));
  const connection = await connect(config, options.emulator);
  try {
    const manifest = await withSpinner('Discovering collections', (update) =>
      saveArchive(
        directory,
        connection.projectId,
        exportCollections(connection.db, config, update),
        options.pretty,
        timestamp,
      ),
    );
    logger.info('Backup complete');
    logger.table([
      ['Project', manifest.projectId],
      ['Target', connection.emulatorHost ?? 'Live Firestore'],
      ['Collections', manifest.totalCollections],
      ['Documents', manifest.totalDocuments],
      ['Elapsed', ((performance.now() - start) / 1000).toFixed(2) + ' s'],
      ['Directory', directory],
    ]);
  } finally {
    await connection.close();
  }
}
