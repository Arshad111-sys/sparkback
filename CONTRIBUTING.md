# Contributing to SparkBack

SparkBack reads and writes user data. A useful change makes it possible to verify what will happen before running a live restore.

## Develop locally

Use a current Node.js 22, 24, or 26 release with npm. The project uses strict TypeScript and native ESM. Keep `.js` extensions on relative imports so they resolve in Node after compilation.

```sh
npm ci
npm run build
node dist/cli.js --help
npm run typecheck
npm run lint
npm run format:check
npm test
```

Run `npm run format` to apply Prettier. For an individual test file, run `npx vitest run tests/serializer.test.ts`. The default suite uses fixtures and local doubles. It requires neither a Google account nor a running Firestore instance.

Use `npm-shrinkwrap.json` as the lockfile. This [publishable lockfile](https://docs.npmjs.com/cli/v11/configuring-npm/npm-shrinkwrap-json/) records the dependency versions tested with the CLI. Commit changes to it with dependency changes. Local tarball installs can re-resolve indirect dependencies. Two explicit `@firebase/database-*` pins keep Firebase Admin's dependency tree compatible with Node 22 even in that case. The esbuild override selects the patched development binary. Recheck these constraints during upgrades.

## Exercise the Firestore emulator

Use Java 25 or later and the [Firebase Local Emulator Suite](https://firebase.google.com/docs/emulator-suite/connect_firestore). From the repository root, run the same integration command used by CI.

```sh
npx --yes firebase-tools@16.0.1 emulators:exec --only firestore --project demo-sparkback "npm run test:emulator"
```

This starts a loopback emulator on port 8787, builds SparkBack, seeds temporary collections, and runs the compiled CLI in subprocesses. The tests cover missing parents, nested records, tagged values, integer-valued doubles, live and offline diffs, dry runs, merge and replace behavior, and a 451-document restore. Each test cleans up its generated documents. The Firebase CLI stops the emulator when the command exits. The bundled deny-all rules are for these local tests only.

To explore manually, run the following in one terminal.

```sh
npx --yes firebase-tools@16.0.1 emulators:start --only firestore --project demo-sparkback
```

In a separate terminal set `FIRESTORE_EMULATOR_HOST` for that shell. On PowerShell use `$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8787"`. On Bash or zsh use `export FIRESTORE_EMULATOR_HOST=127.0.0.1:8787`. Then run the following commands from the checkout.

```sh
npm run build
node dist/cli.js backup --emulator --project demo-sparkback -o ./backups/local
node dist/cli.js inspect ./backups/local
node dist/cli.js restore ./backups/local --dry-run
node dist/cli.js restore ./backups/local --emulator --project demo-sparkback
node dist/cli.js diff ./backups/local --live --emulator --project demo-sparkback --json
```

A fresh emulator is empty. Use the integration command above for a populated test. Repeated exports need fresh directories. Close the test terminal when finished to clear the environment variable. Keep real credentials and production data out of test runs.

## Code and review

1. Open an issue describing the user-visible behavior. Use a minimal synthetic backup when reporting a bug. Never attach private keys, real backups, access tokens, or customer IDs.
2. Create a focused branch and add a regression test. Keep archive changes compatible or introduce an explicit schema version and migration guidance.
3. Run the checks above. For Firestore, CLI, or dependency changes, include the emulator test. The whole-double adapter in `src/utils/double.ts` depends on an internal SDK scalar encoder. Verify the wire-format integration case after any SDK update.
4. Open a pull request explaining the behavior, tests, quota impact, and any changes to write safety. Include before and after CLI output when helpful. Submit code under the project's MIT license.

## Release v1.0.0

The package version is already `1.0.0`. Before publishing, confirm that the package name is available to your npm account. Check out the `v1.0.0` tag, verify that the working tree is clean, and review the [CI results](https://github.com/Arshad111-sys/sparkback/actions).

```sh
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm audit
npx --yes firebase-tools@16.0.1 emulators:exec --only firestore --project demo-sparkback "npm run test:emulator"
npm pack --dry-run
npm pack
```

Review the package file list. It should contain only the compiled CLI, package metadata, shrinkwrap, README, and license. Test the tarball in an empty directory. Publishing is a separate maintainer action. Log in to the intended registry and follow [npm's publishing instructions](https://docs.npmjs.com/cli/v11/commands/npm-publish/) and [two-factor authentication requirements](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/).

```sh
npm login
npm whoami
npm publish ./sparkback-1.0.0.tgz --access public --dry-run
npm publish ./sparkback-1.0.0.tgz --access public
npx --yes sparkback@1.0.0 --version
```

After successful publication, record the release notes and update the installation instructions on the default branch.
