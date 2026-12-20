# SparkBack

![Node.js 22 and up](https://img.shields.io/badge/Node.js-22%2B-34683a)
[![License MIT](https://img.shields.io/badge/license-MIT-315784)](LICENSE)
[![CI](https://github.com/Arshad111-sys/sparkback/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Arshad111-sys/sparkback/actions/workflows/ci.yml)

SparkBack backs up Cloud Firestore documents to local JSON, compares snapshots, and restores selected data on Firebase Spark using the Admin SDK.

## Why use it

- Export root collections and their descendants, including subcollections below missing documents.
- Preserve timestamps, geographic points, document references, bytes, signed 64-bit integers, special numeric values, and vectors.
- Compare two directories offline or compare a directory with live Firestore. Produce a readable report or JSON for scripts.
- Verify file checksums and preview a restore with no database access.
- Restore in small batches, with merge mode, transient-error retries, and explicit live-write confirmation.

The [managed import and export service](https://firebase.google.com/docs/firestore/manage-data/export-import) requires billing. SparkBack uses ordinary Firestore requests instead. **Watch your quota.** Listing documents, fetching their data, and discovering subcollections can consume several reads per document. A live diff performs another traversal. Restores consume writes. Check [Firestore pricing](https://firebase.google.com/docs/firestore/pricing) and [free quotas](https://firebase.google.com/docs/firestore/quotas) before a large run.

## Install

Use Node.js 22 or later. Prefer a current patch release of 22, 24, or 26. A transitive dependency requires at least 22.12 on the Node 22 line for strict engine checks.

From your project directory, install the tagged release as a development dependency. You'll need npm and Git to build the CLI from source.

```sh
npm i -D github:Arshad111-sys/sparkback#v1.0.0
npx sparkback --version
```

Once SparkBack is published to npm, you can also run it on demand or install it by package name.

```sh
npx sparkback --help
npm install --global sparkback
sparkback --version
```

From a source checkout, use the compiled entry point in place of `sparkback`.

```sh
npm ci
npm run build
node dist/cli.js --help
```

You can also install the release tarball with `npm install --global ./sparkback-1.0.0.tgz`.

## Quick start

Run these commands in the project where you installed SparkBack. The wizard stores a **path** to a service account file. Leave it blank to use environment credentials or the emulator.

```sh
npx sparkback init
npx sparkback backup -k /secure/service-account.json -o ./backups/before --pretty
npx sparkback inspect ./backups/before
npx sparkback restore ./backups/before --dry-run
```

After making changes, compare two exports. The left side is the baseline.

```sh
npx sparkback backup -k /secure/service-account.json -o ./backups/after
npx sparkback diff ./backups/before ./backups/after
npx sparkback diff ./backups/before --live -k /secure/service-account.json --json
```

Try a restore on the emulator before touching a live project. The [contributor guide](CONTRIBUTING.md) includes a full local test with generated data.

```sh
npx sparkback restore ./backups/before --emulator --project demo-sparkback --collections users
npx sparkback diff ./backups/before --live --emulator --project demo-sparkback -c users
```

## Commands

| Command                              | Behavior                                                                          | Options                                                                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `sparkback init`                     | Create a local config without overwriting one                                     | Interactive in a terminal, defaults when piped                                                                                            |
| `sparkback backup`                   | Export the default database, one file per root                                    | `-k, --key <path>`, `--project <id>`, `-o, --out <dir>`, `-c, --collections <names...>`, `--exclude <names...>`, `--pretty`, `--emulator` |
| `sparkback inspect <backupDir>`      | Verify the whole backup and display UTC time, project, counts, size, and checksum | None                                                                                                                                      |
| `sparkback diff <backupA> <backupB>` | Compare local files offline                                                       | `--json`, `-c, --collections <names...>`, `--exclude <names...>`                                                                          |
| `sparkback diff <backupA> --live`    | Compare with Firestore                                                            | Local diff options plus `-k, --key <path>`, `--project <id>`, `--emulator`                                                                |
| `sparkback restore <backupDir>`      | Validate, preview, or write documents                                             | `--dry-run`, `--merge`, `-c, --collections <names...>`, `-k, --key <path>`, `--project <id>`, `--emulator`, `--yes`                       |

Run `sparkback <command> --help` for usage. Place directory arguments before options that take a list. Use space-separated names, for example `-c users posts --exclude logs`. Filters apply to root IDs only. Descendants follow their root. Exclusions win.

### Backup locations

The default path is `./backups/YYYY-MM-DD_HH-mm-ss` in UTC. The configured `out` changes the base directory. An explicit `--out` selects an exact new or empty directory. SparkBack refuses to overwrite a populated directory.

```text
backups/before/
├── manifest.json
└── collections/
    ├── orders.json
    └── users.json
```

Each root contains a document list. Every document has an ID, a separate `fields` map, and a `__subcollections__` list. A null `fields` value records a missing ancestor. Its children are restored without writing an empty document at that path. Unusual, long, or case-sensitive root names use hashed filenames for portability. The manifest retains the original names.

The v1 manifest records the source project, UTC start time, schema version, counts, file sizes, and SHA-256 of each collection file. Its own checksum covers compact metadata in schema order, including those digests. It is written last. An interrupted run can leave partial files. Use a new directory for the next attempt.

### Compare changes

A change is identified by its full document path. A new child leaves the parent unchanged. Array order matters and map key order does not. Use the **same root filters** on both sides of a comparison, especially with a partial backup and `--live`.

```text
users
  + users/lin
  - users/mira
users/ada/posts
  ~ users/ada/posts/welcome
+ 1 added   - 1 removed   ~ 1 modified
```

`--json` writes one report to stdout. Change lists contain paths only. Progress and errors go to stderr. A completed comparison exits with code 0 even when differences exist. Command failures return a nonzero code.

```json
{
  "summary": { "added": 0, "removed": 0, "modified": 1 },
  "collections": [
    {
      "collection": "users/ada/posts",
      "added": [],
      "removed": [],
      "modified": ["users/ada/posts/welcome"]
    }
  ]
}
```

### Restore safely

1. Verify the source using `sparkback inspect ./backups/before`.
2. Preview with `sparkback restore ./backups/before --collections users --dry-run`. This verifies all files and counts selected documents offline. It cannot predict live conflicts or permissions.
3. Back up the destination. Try the restore in a local emulator.
4. For a live write, check the displayed project and type that project ID when prompted.

```sh
npx sparkback restore ./backups/before --project my-project -k /secure/service-account.json --merge -c users
```

The default replaces fields on matching documents. `--merge` passes `{ merge: true }` to Firestore. Both modes create missing documents and leave unrelated documents in place. Neither deletes extra documents. The restore selection comes from `--collections` alone and defaults to every root in the archive. Missing requested roots are an error.

Live restores without a terminal require `--yes`. This bypasses confirmation. Use it only with a verified destination. Batches contain up to 450 operations and may be smaller for large payloads. SparkBack retries transient commit failures up to three times with exponential backoff and jitter. Each batch commits independently. If a later batch fails, earlier batches remain in the database. Check the destination with a live diff before retrying.

## Configuration and credentials

SparkBack reads `sparkback.config.json` in the current directory. All fields are optional. Relative paths resolve from there.

```json
{
  "serviceAccount": null,
  "projectId": "my-project",
  "out": "./backups",
  "collections": ["users", "orders"],
  "exclude": ["debug"]
}
```

| Setting                      | Resolution order                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Credentials                  | `--key`, `SPARKBACK_KEY`, `serviceAccount`, `GOOGLE_APPLICATION_CREDENTIALS`, Application Default Credentials            |
| Project                      | `--project`, `SPARKBACK_PROJECT_ID`, `projectId`, `GOOGLE_CLOUD_PROJECT`, `GCLOUD_PROJECT`, key's project ID             |
| Base output path             | `SPARKBACK_OUT`, `out`, `./backups`                                                                                      |
| Backup and live diff filters | CLI flags, comma-separated `SPARKBACK_COLLECTIONS` and `SPARKBACK_EXCLUDE`, config arrays                                |
| Emulator                     | `FIRESTORE_EMULATOR_HOST` automatically selects emulator mode. `--emulator` defaults to `127.0.0.1:8080` if it is unset. |

For non-key [Application Default Credentials](https://firebase.google.com/docs/admin/setup), specify the project explicitly. Emulator mode uses the configured project or `demo-sparkback` and ignores service account files. Provide a trusted `host:port` without a URL scheme. The repository's Firebase test configuration uses port **8787**. `firebase emulators:exec` sets the matching environment variable for you.

## Security and scope

- **Never commit service account keys, local config, backups, or diff reports.** Add the exact paths to `.gitignore`. Keep credentials outside the repository and restrict file access. Store backups on an encrypted volume. The JSON contains plaintext.
- The [Admin SDK bypasses Firestore Security Rules](https://firebase.google.com/docs/firestore/security/get-started). Use least-privilege IAM and separate read and restore identities. Run SparkBack from a trusted directory and review the config before using credentials.
- Checksums detect corruption. Anyone who can replace the files can recompute them. Restore only trusted archives. Only connect to trusted emulators because the emulator transport is unencrypted.
- This is a document-level traversal of the default database. Pause writers for a consistent export. Indexes, rules, IAM, metadata such as document creation times, and other Firebase services are outside its scope.
- References are stored as relative document paths and rebound to the target project. To retain the distinction between whole-valued doubles and integers, SparkBack checks the Firestore SDK encoder before writing an explicit double. An incompatible encoder stops the restore. Unsupported value classes stop export.
- Export holds one root in memory at a time. Verification and restore retain the parsed backup, and comparison retains both sides. For large databases, run separate backups per root and plan for available RAM and disk.

See [CONTRIBUTING.md](CONTRIBUTING.md) for development, integration tests, and publishing. SparkBack is released under the [MIT License](LICENSE).
