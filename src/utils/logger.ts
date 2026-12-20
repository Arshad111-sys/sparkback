import { stripVTControlCharacters } from 'node:util';
import chalk from 'chalk';
import ora from 'ora';

/** Render untrusted IDs and error messages on one terminal line. */
export function printable(text: string): string {
  return stripVTControlCharacters(text).replace(
    /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

export const logger = {
  info(message: string) {
    console.log(message);
  },
  warn(message: string) {
    console.error(chalk.yellow('Warning') + '  ' + printable(message));
  },
  error(message: string) {
    console.error(chalk.red('Error') + '  ' + printable(message));
  },
  table(rows: [string, string | number][]) {
    const width = rows.reduce((max, [name]) => Math.max(max, printable(name).length), 0);
    for (const [name, value] of rows)
      console.log(
        '  ' + chalk.dim(printable(name).padEnd(width)) + '  ' + printable(String(value)),
      );
  },
};

export function size(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  const power = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
  return (bytes / 1024 ** power).toFixed(2) + ' ' + ['B', 'KiB', 'MiB', 'GiB'][power];
}

export type Progress = (message: string) => void;

/** Keep stdout suitable for piping, and always restore the cursor on failure. */
export async function withSpinner<T>(
  title: string,
  task: (update: Progress) => Promise<T>,
): Promise<T> {
  const spinner = process.stderr.isTTY
    ? ora({ text: title, stream: process.stderr }).start()
    : undefined;
  try {
    return await task((message) => {
      if (spinner) spinner.text = printable(message);
    });
  } finally {
    spinner?.stop();
  }
}
