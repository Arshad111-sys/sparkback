#!/usr/bin/env node
import { Command } from 'commander';
import pkg from '../package.json' with { type: 'json' };
import { backup } from './commands/backup.js';
import { diff } from './commands/diff.js';
import { init } from './commands/init.js';
import { inspect } from './commands/inspect.js';
import { restore } from './commands/restore.js';
import { logger } from './utils/logger.js';

/** Register connection options on commands that can access Firestore. */
function database(command: Command): Command {
  return command
    .option('-k, --key <path>', 'service account JSON file')
    .option('--project <id>', 'target Firebase project ID')
    .option('--emulator', 'use FIRESTORE_EMULATOR_HOST or 127.0.0.1:8080')
    .option('-c, --collections <names...>', 'limit to named root collections');
}

const program = new Command()
  .name('sparkback')
  .description('Back up, compare and restore Cloud Firestore documents locally.')
  .version(pkg.version)
  .showHelpAfterError()
  .showSuggestionAfterError();

program.command('init').description('Create sparkback.config.json interactively').action(init);

database(program.command('backup').description('Recursively export documents and subcollections'))
  .option('-o, --out <dir>', 'exact backup directory (default: ./backups/<UTC timestamp>)')
  .option('--exclude <names...>', 'skip named root collections')
  .option('--pretty', 'indent collection JSON')
  .action(backup);

database(program.command('restore <backupDir>').description('Write a verified backup to Firestore'))
  .option('--dry-run', 'validate and count without connecting')
  .option('--merge', 'merge fields instead of replacing matching documents')
  .option('--yes', 'skip the live database confirmation')
  .action(restore);

database(
  program
    .command('diff <backupA> [backupB]')
    .description('Compare two backups or use --live for the current database'),
)
  .option('--exclude <names...>', 'skip named root collections')
  .option('--live', 'use Firestore as the second snapshot')
  .option('--json', 'emit a JSON change report')
  .action(diff);

program
  .command('inspect <backupDir>')
  .description('Verify files and show counts, sizes and metadata')
  .action(inspect);

try {
  await program.parseAsync();
} catch (error) {
  logger.error(error instanceof Error ? error.message : 'Unexpected command failure.');
  process.exitCode = 1;
}
