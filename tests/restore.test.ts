import { mkdtemp, rm, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { batches, restore, selectRoots, writeDocuments } from '../src/commands/restore.js';
import { saveArchive } from '../src/archive.js';
import { documents } from '../src/tree.js';
import { example } from './fixtures.js';
import * as firebase from '../src/firebase.js';

function fakeClient(failures: Error[] = []) {
  const calls: unknown[][][] = [];
  const db = {
    doc: (path: string) => ({ path }),
    batch: () => {
      const group: unknown[][] = [];
      calls.push(group);
      return {
        set: (...args: unknown[]) => group.push(args),
        commit: async () => {
          const fail = failures.shift();
          if (fail) throw fail;
        },
      };
    },
  } as unknown as Firestore;
  return { db, calls };
}

const entries = Array.from({ length: 901 }, (_, index) => ({
  path: 'r/' + index,
  fields: { index },
}));

describe('batch writer', () => {
  it('commits at most 450 writes and never commits an empty batch', async () => {
    const { db, calls } = fakeClient();
    expect(await writeDocuments(db, entries)).toBe(901);
    expect(await writeDocuments(db, [])).toBe(0);
    expect(calls.map((c) => c.length)).toEqual([450, 450, 1]);
    expect(calls[0]?.[0]).toEqual([{ path: 'r/0' }, { index: 0 }]);
  });
  it('splits batches earlier for large fields and retries smaller groups on size errors', async () => {
    const large = entries
      .slice(0, 8)
      .map((e) => ({ ...e, fields: { str: 'x'.repeat(1024 * 1024 - 1024) } }));
    expect(Array.from(batches(large))).toHaveLength(2);
    const { db, calls } = fakeClient([new Error('Request payload too large')]);
    expect(await writeDocuments(db, entries.slice(0, 5))).toBe(5);
    expect(calls.map((c) => c.length)).toEqual([5, 2, 3]);
  });
  it('uses merge on every write and skips absent ancestors', async () => {
    const { db, calls } = fakeClient();
    const roots = selectRoots(example, ['users']);
    expect(await writeDocuments(db, documents(roots), true)).toBe(3);
    expect(calls[0]?.[2]).toEqual([
      { path: 'users/missing/notes/n1' },
      { active: true },
      { merge: true },
    ]);
    expect(() => selectRoots(example, ['typo'])).toThrow(/Missing from backup/);
  });
  it('backs off after transient failures and rebuilds the same batch', async () => {
    const { db, calls } = fakeClient([
      Object.assign(new Error(), { code: 14 }),
      Object.assign(new Error(), { code: 'aborted' }),
    ]);
    const pause = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined);
    expect(await writeDocuments(db, entries.slice(0, 2), false, undefined, pause)).toBe(2);
    expect(calls).toHaveLength(3);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[2]).toEqual(calls[0]);
    expect(pause.mock.calls[0]?.[0]).toBeGreaterThanOrEqual(250);
    expect(pause.mock.calls[1]?.[0]).toBeGreaterThanOrEqual(500);
  });
  it('stops on permanent errors and caps transient retries', async () => {
    for (const [code, attempts] of [
      [7, 1],
      [8, 4],
    ] as const) {
      const failures = Array.from({ length: 5 }, () =>
        Object.assign(new Error('failed'), { code }),
      );
      const { db, calls } = fakeClient(failures);
      await expect(writeDocuments(db, entries, false, undefined, async () => {})).rejects.toThrow(
        '0 confirmed writes',
      );
      expect(calls).toHaveLength(attempts);
    }
  });
});

describe('restore safeguards', () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'sparkback-restore-'));
    await saveArchive(folder, 'demo-test', example);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(folder, { recursive: true, force: true });
  });
  it('dry-runs a filtered selection without opening any database or credentials', async () => {
    const connect = vi.spyOn(firebase, 'connect');
    await restore(folder, { dryRun: true, collections: ['users'], key: 'missing.json' });
    expect(connect).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/Documents\s+3/));
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/Collections\s+3/));
  });
  it('validates unselected collections before connecting', async () => {
    const connect = vi.spyOn(firebase, 'connect');
    await appendFile(join(folder, 'collections', 'settings.json'), ' ');
    await expect(restore(folder, { yes: true, collections: ['users'] })).rejects.toThrow(
      /checksum/i,
    );
    expect(connect).not.toHaveBeenCalled();
  });
  it('fails closed when noninteractive and live, and permits explicit opt-in', async () => {
    const { db, calls } = fakeClient();
    const close = vi.fn(async () => {});
    vi.spyOn(firebase, 'connect').mockResolvedValue({ db, projectId: 'target', close });
    vi.spyOn(process, 'stdin', 'get').mockReturnValue({ isTTY: false } as typeof process.stdin);
    await expect(restore(folder, {})).rejects.toThrow(/--yes/);
    expect(calls).toHaveLength(0);
    await restore(folder, { yes: true });
    expect(calls[0]).toHaveLength(4);
    expect(close).toHaveBeenCalledTimes(2);
  });
});
