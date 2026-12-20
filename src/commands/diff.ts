import { isDeepStrictEqual } from 'node:util';
import chalk from 'chalk';
import { readArchive } from '../archive.js';
import { loadConfig, type Options } from '../config.js';
import { connect } from '../firebase.js';
import { documents, type StoredCollection } from '../tree.js';
import { logger, printable, withSpinner } from '../utils/logger.js';
import { selected } from '../utils/paths.js';
import { exportCollections } from './backup.js';

type Kind = 'added' | 'removed' | 'modified';
interface Changes {
  collection: string;
  added: string[];
  removed: string[];
  modified: string[];
}
export interface Report {
  summary: Record<Kind, number>;
  collections: Changes[];
}

/** Diff by full path. Map field ordering is irrelevant, array ordering is significant. */
export function diffCollections(before: StoredCollection[], after: StoredCollection[]): Report {
  const index = (roots: StoredCollection[]) =>
    new Map(Array.from(documents(roots), (d) => [d.path, d.fields]));
  const a = index(before),
    b = index(after);
  const report: Report = { summary: { added: 0, removed: 0, modified: 0 }, collections: [] };
  const groups = new Map<string, Changes>();
  const paths = Array.from(new Set([...a.keys(), ...b.keys()])).sort();
  for (const path of paths) {
    let kind: Kind;
    if (!a.has(path)) kind = 'added';
    else if (!b.has(path)) kind = 'removed';
    else if (!isDeepStrictEqual(a.get(path), b.get(path))) kind = 'modified';
    else continue;
    const collection = path.slice(0, path.lastIndexOf('/'));
    let changes = groups.get(collection);
    if (!changes) {
      changes = { collection, added: [], removed: [], modified: [] };
      groups.set(collection, changes);
    }
    changes[kind].push(path);
    report.summary[kind]++;
  }
  report.collections = [...groups.values()];
  return report;
}

function render(report: Report) {
  for (const changes of report.collections) {
    logger.info(chalk.bold(printable(changes.collection)));
    for (const path of changes.added) logger.info(chalk.green('  + ' + printable(path)));
    for (const path of changes.removed) logger.info(chalk.red('  - ' + printable(path)));
    for (const path of changes.modified) logger.info(chalk.yellow('  ~ ' + printable(path)));
  }
  const { added, removed, modified } = report.summary;
  logger.info(
    [
      chalk.green(`+ ${added} added`),
      chalk.red(`- ${removed} removed`),
      chalk.yellow(`~ ${modified} modified`),
    ].join('   '),
  );
}

/** With --live, compare the local baseline against the selected database without writing files. */
export async function diff(
  a: string,
  b: string | undefined,
  options: Options & { live?: boolean; json?: boolean },
): Promise<void> {
  if (Boolean(b) === Boolean(options.live))
    throw new Error('Specify a second backup directory or --live.');
  const { roots: before } = await readArchive(a);
  let report: Report;
  if (b) {
    const { roots: after } = await readArchive(b);
    const filter = (root: StoredCollection) => selected(root.id, options);
    report = diffCollections(before.filter(filter), after.filter(filter));
  } else {
    const config = await loadConfig(options);
    const connection = await connect(config, options.emulator);
    try {
      report = await withSpinner('Comparing against ' + connection.projectId, async (update) => {
        const after: StoredCollection[] = [];
        for await (const root of exportCollections(connection.db, config, update, false))
          after.push(root);
        return diffCollections(
          before.filter((root) => selected(root.id, config)),
          after,
        );
      });
    } finally {
      await connection.close();
    }
  }
  if (options.json) logger.info(JSON.stringify(report, null, 2));
  else render(report);
}
