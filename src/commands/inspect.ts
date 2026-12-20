import { readArchive } from '../archive.js';
import { logger, size, withSpinner } from '../utils/logger.js';

/** Include all descendants in each root's statistics. */
export async function inspect(directory: string): Promise<void> {
  const { manifest, bytes } = await withSpinner('Checking backup integrity', () =>
    readArchive(directory),
  );
  logger.info('Verified Firestore backup');
  logger.table([
    ['Project', manifest.projectId],
    ['Created (UTC)', manifest.timestamp],
    ['Schema', manifest.schemaVersion],
    ['Collections', manifest.totalCollections],
    ['Documents', manifest.totalDocuments],
    ['Size', size(bytes) + ' (' + bytes + ' bytes)'],
    ['SHA-256', manifest.checksum],
  ]);
  if (manifest.collections.length) {
    logger.info('\nRoot collections including descendants');
    logger.table(
      manifest.collections.map((entry) => [
        entry.id,
        `${entry.totalDocuments} docs   ${entry.totalCollections} collections   ${size(entry.bytes)}`,
      ]),
    );
  }
}
