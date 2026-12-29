# Changelog

All notable changes to this project are documented in this file.

## v2.0.3 (2026-12-29) — No plan is lost without a word

`deep_planning` said that a step or a finished plan was saved even when nothing could be written, for example because the disk was full or the folder was read-only. Now it says so. Restart every client that runs Yggdrasil after you update.

### Fixed

- A step that cannot be saved in the session log gives an error with the reason. Nothing changes, so you can send the same step again. If it was `finalize`, the error still contains the plan.
- If a write fails and the log cannot be read either, the answer says that it is not known whether the step was saved, and how to go on.
- If the step is in the session log but the Markdown file or the plans index could not be written, the answer says which one is missing and why. Without the Markdown file, `get_plan` returns the log, which has the plan. If both are missing at the end of a plan, `list_plans` can go on showing it as in progress. The answer says that too.
- `finalize` and `promote_plan` never replace a file. If the name was taken after the session began, the answer to `finalize` says that no Markdown file was written. `promote_plan` no longer takes a name that goes with a session log in the folder.
- New logs and Markdown files get their name only when they are whole, so a server that is killed leaves no half-written plan. What it can leave is a file `yggdrasil-new-….tmp`, which is removed after a day, when a plan is next begun, finished, promoted or archived. A disk without hard links (FAT, exFAT) gets a copy instead, which can stay in part if the write fails.
- When two servers begin a plan with the same name at the same moment, the second gets the error that the name already exists. Before, both wrote to one log.
- `archive_plans`: `sessionIds` now works together with `olderThan` and `source`. A plan must meet all that is given, and `skipped` says why one that you named was left out. Before, `sessionIds` made the others count for nothing. An empty text or an empty list for `sessionIds` is an error. Before, an empty text counted as not given, so `source: "yggdrasil"` with it archived every session.
- The repair of the index gives a session a Markdown file only if the file holds exactly the plan of that session. Before, the name was enough, so a session could get the plan of another. A Markdown file that you have edited is therefore not given back to its session if the index entry is lost: it stays in the folder without being listed, and `get_plan` returns the log. If the file cannot be read at that moment, the session is left out of the list until it can.
- A Markdown file whose name goes with a session log in the folder no longer counts as a Claude Code plan. Before, `archive_plans` and `promote_plan` could take the plan of a session that was just being finished. If the log is damaged, empty or a link and the index entry is lost too, the file is in no list.
- `archive_plans` with `olderThan`: a Claude Code plan is as old as the last change of its file. Before, the date in its name counted, or the day of the change from midnight. A plan whose date cannot be read is never old enough, and is in `skipped`. Before, it was archived. The highest value is 100,000,000 days. Before, a higher one archived every plan.
- `list_plans`, `archive_plans` and `promote_plan` take regular files only, not a folder or a pipe with the name of a plan. A plan that is in the index stays in the list even if its file has become one. An ID that is given twice in `sessionIds` counts once.
- `archive_plans` leaves a plan where it is if a plan outside the selection has the same file, and says so in `skipped`. An index of an earlier version can have one Markdown file in two entries.
- An archive that is sent while a plan is being finished waits for it. Before, the archived plan could come back into the index.
- `promote_plan` gives an error and changes nothing if the old file cannot be removed. It keeps the old file, and says so in `note`, if that was replaced in the meantime, or if the new name cannot be taken back. An edit in place during the promotion goes into the promoted file, without a note.
- If two servers finalize the same session, its index entry keeps the first Markdown file. The second plan is in the log only.
- A pipe in the place of a log, a plan or the index gives an error. Before, it could block the server for ever.
- If only the lock file of the index cannot be removed, the save still counts.
- A session can be continued after a write that stopped half way. Before, a cut-off last line in the log made the session impossible to resume, and could spoil the next entry.
- If the plans folder is removed while the server runs, the next step creates it again.

### Changed

- `deep_planning` answers only when its files are written. If another server holds the lock of the plans index, beginning or finalizing a plan can take up to 10 seconds.
- Steps that a client sends to one server at the same time run one after the other, and so do `promote_plan` and `archive_plans` with `dryRun: false`.
- A session log that the server may write but not read can no longer be continued.
- If a link takes the place of the session log, the error now begins with "The step was not saved".
- **CI checks each commit once.** A release pushed the same commit to a branch, to `main` and as a tag, and ran the full checks each time. The later runs now reuse the first pass, when GitHub's record of the runs proves that this exact commit passed them in the last 24 hours. Any doubt means the full checks. Pull requests, manual runs and repeated runs always do them, and the secret scan runs every time. The rules are in `scripts/ci-checks.mjs`.
- One job, **Checks passed**, now stands before everything that publishes. A manual run that is started on a version tag no longer publishes. This change and the one above do not affect the package.

## v2.0.2 (2026-12-25) — Plan files stay inside the plans folder

Security release: session names and stored file names are now kept inside the plans folder. Update from any earlier version, and restart every client that runs Yggdrasil.

### Security

- A session ID or file name, whether it comes from a tool call, a session log or the plans index, must be a plain name: no slash, backslash or control character, not only dots and spaces, and at most 255 characters. Every name that earlier versions made is a plain name.
- A session is resumed, or added to the index again, only from a log that holds the same session ID as its file name.
- An index entry with a name that is not plain is not used. The session comes back from its log if it has one, and the old index is kept as `yggdrasil-plans-index.damaged-….json`.
- Links (symbolic links) in the plans folder are not followed. `list_plans` leaves out a linked file that is not in the index. A plan that is in the index stays listed, but its linked file cannot be opened or archived. The plans folder itself may still be a link. What this cannot prevent is in [SECURITY.md](SECURITY.md#plan-files).

### Fixed

- `promote_plan` and `archive_plans` check that the next index can be written before they move a file.
- `archive_plans` puts a plan that cannot be archived in `skipped`, with the reason, and goes on with the others. Before, one such plan stopped the run.

### Changed

- If the index file is a link, `list_plans`, `get_plan`, `promote_plan` and `archive_plans` stop with an error, and new sessions are saved in their logs only. Put the file itself in place of the link.
- If `archive` in the plans folder, or a year folder in it, is a link, `archive_plans` skips the plans and says why. To keep the archive elsewhere, move it there yourself.
- If a link takes the place of the log of an open session, the next step is refused and changes nothing.
- If a link stands where the Markdown file of a plan belongs, finalizing says that no Markdown file was written. The plan is in the answer and in the session log, which `get_plan` returns.
- A Markdown file with a backslash or control character in its name (on Windows also a colon) is no longer listed, promoted or archived. It stays where it is. No version of Yggdrasil makes such a name.
- `promote_plan` takes a file directly in the plans folder, not one in a subfolder.

## v2.0.1 (2026-12-24) — Clean shutdown, contained pre-releases

### Fixed

- The server stops cleanly on SIGTERM and SIGINT. It stops reading requests, finishes the saves and answers in progress, and exits, after 5 seconds at most. Before, the signal could cut off a save, and a container ignored it until `docker stop` killed the server.
- A pre-release no longer replaces the public `latest` downloads, `SHA256SUMS` and the install page, and its GitHub Release is marked as a pre-release. npm already kept pre-releases under `next`.

### Changed

- A stable release uploads all its versioned files before it replaces the `latest` downloads.

## v2.0.0 (2026-12-24) — Safe plan storage

Restart every client that runs Yggdrasil after you update. Older versions don't use the new index lock, so one that is still running can overwrite entries that the new version saved.

### Breaking

- `archive_plans`: `dryRun: false` now needs a filter: `olderThan`, `sessionIds`, or a `source` of `yggdrasil`, `cc` or `promoted`. Without one, or with `source: "all"` alone, the call returns an error and moves nothing. Before, it archived every plan, active sessions included. Previews work as before.

### Fixed

- Saves from several processes no longer lose each other's entries in the plans index. A crashed process does not block the others, and a save never takes the lock from a running one: it gives up after 10 seconds, and the session is added from its log later.
- A damaged index no longer loses the plans that were in it. The next use rebuilds it from the session logs and carries over the promoted plans that can still be read. The damaged file is kept as `yggdrasil-plans-index.damaged-….json`.
- Sessions that are on disk but missing from the index come back. The first use of a plan tool, or the first saved plan, after the update adds them, so `list_plans` can show many more sessions than before. Session files are not changed. A session whose Markdown plan exists but whose entry still said "in progress" is corrected too.
- `archive_plans` no longer overwrites a file of the same name in the archive. The new file gets a number, and the result lists the new names in `archivedAs`.
- `list_plans`: promoted plans count as `complete`, not `in-progress`.
- An index file that exists but cannot be read is reported. Before, it was treated as empty and could be replaced.
- README: correct the plugin command (`--plugin-url`), say where older versions are kept, and drop claims about features that do not exist.

### Changed

- Every release uploads the install page together with the bundles.

### Removed

- The public roadmap.

## v1.3.7 (2026-12-24) — Pin pnpm to the Dependabot version

### Changed

- Pin pnpm 12.22.0 instead of 12.30.1. Dependabot's npm jobs fail when a project pins a pnpm 12 version other than the one in Dependabot's image ([dependabot-core #17187](https://github.com/dependabot/dependabot-core/issues/17187)). No dependency version changes.

## v1.3.6 (2026-12-24) — pnpm 12

### Changed

- Move the build toolchain from pnpm 10.34.10 to [pnpm 12.30.1](https://github.com/pnpm/pnpm/releases/tag/v12.30.1), pinned with its hash. The dependency overrides move from `package.json` to `pnpm-workspace.yaml`. No dependency version changes, and the npm package and bundles contain the same files.
- `pnpm-lock.yaml` now also records the pnpm version and the hashes of its binaries.
- The container build and the `.mcpb` build copy `pnpm-workspace.yaml` before they install.

## v1.3.5 (2026-12-24) — Drop the unused esbuild override

### Removed

- The `esbuild` override and its locked packages. Vite 7 was the only consumer, and Vite 8 bundles with Rolldown.

## v1.3.4 (2026-12-24) — Vite 8 for the test toolchain

### Changed

- Update Vite from 7.3.8 to 8.4.5, used only to run the tests, and raise its override to `>=8.3.7 <9`. That floor includes the fixes for [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) and the earlier 2026 advisories. Rolldown replaces Rollup in the development tree. The published package and bundles do not contain Vite.

## v1.3.3 (2026-12-24) — Bundle builder on patched Zod

### Security

- Run the development-only bundle builder `@anthropic-ai/mcpb` on Zod 4.6.7 through a scoped override, for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). This removes the last Zod 3 copy from the lockfile, and the full audit is clean. The published package and bundles already used Zod 4.6.7.

### Added

- Tests that run `mcpb validate` on the source manifest and on four broken ones.

## v1.3.2 (2026-12-24) — Dependency maintenance

### Security

- Raise the `hono` override floor to 4.13.26 for [GHSA-fchq-xxfc-3c5m](https://github.com/advisories/GHSA-fchq-xxfc-3c5m) (low). The flaw is in the AWS Lambda adapters, which this stdio server does not use. The lockfile resolves 4.13.28.

### Changed

- Update the MCP SDK to 1.32.3.
- Update Biome to 2.6.12, lint-staged to 17.7.1 and Oxlint to 1.99.0, and refresh the in-range transitive packages.
- Pin `softprops/action-gh-release` to the verified 3.0.6 release commit.

## v1.3.1 (2026-12-22) — Changelog clean-up

- Trim maintainer-only infrastructure notes from the v1.2.0 entry. The package itself works the same as v1.3.0.

## v1.3.0 (2026-12-22) — Claude model compatibility, plan search fix

### Changed

- `sequential_thinking`: the tool description now says not to call it from Claude Fable 5, Mythos 5, Opus 5, Sonnet 5.5, Haiku 5.5 and later. These models can refuse a request to write their reasoning into a tool input. The tool itself is unchanged and stays available to other models. See README → Claude model compatibility.
- `deep_planning`: the tool description no longer suggests calling `sequential_thinking` between phases, and asks for a short justification in `rationale`.
- The Claude Desktop and plugin descriptions and the install page lead with `deep_planning`.

### Fixed

- `list_plans`: `keyword` now searches the problem text of named plans as well as the name, as documented. Spaces, hyphens and underscores match each other, so `smoke test` finds `smoke-test`.
- The R2 prune test no longer depends on a fixed upload date, which began to fail on 2026-12-20.

## v1.2.21 (2026-12-12) — Node types patch

- Update the Node 24 type definitions to 24.19.5.

## v1.2.20 (2026-12-12) — pnpm security update

### Security

- Update the build toolchain to [pnpm 10.34.10](https://github.com/pnpm/pnpm/releases/tag/v10.34.10), which patches its bundled `cross-spawn` and hardens lockfile parsing.

## v1.2.19 (2026-12-12) — Toolchain maintenance

### Changed

- Update Biome to 2.6.10, lint-staged to 17.7.0, Oxlint to 1.97.0 and pnpm to 10.34.9.
- Use Corepack 0.37.0 for the container build.
- Pin workflow actions to the verified commits for their current release tags.

## v1.2.18 (2026-12-12) — Dependency maintenance

### Security

- Raise the `hono` and `@hono/node-server` override floors to 4.13.16 and 2.1.6. The lockfile resolves 4.13.24 and 2.1.11.
- Raise the development-only `node-forge` floor to 1.4.4 for [GHSA-w73w-hhm4-q25p](https://github.com/advisories/GHSA-w73w-hhm4-q25p) and the three earlier advisories.
- Patch [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh) on both `cross-spawn` major lines. The lockfile resolves 6.0.10 and 7.1.2.
- The full audit still reports [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) in Zod 3.25.76, required by the development-only bundle builder `@anthropic-ai/mcpb` 2.1.2. Production uses Zod 4.6.7 and passes the production audit.

### Changed

- Update Biome to 2.6.9, Node 24 types to 24.19.4, Vitest and its coverage provider to 5.1.2, lint-staged to 17.6.3, Oxlint to 1.96.0, semver to 7.8.6 and Vite to 7.3.8.
- Refresh the in-range transitive updates from the maintenance PRs.

## v1.2.17 (2026-10-29) — Dependency updates, two audit fixes

- Runtime: `@modelcontextprotocol/sdk` 1.32.1 -> 1.32.2 (specifier `^1.32.2`).
- Dev tooling: `oxlint` 1.89.0 -> 1.90.0, `@biomejs/biome` 2.6.2 -> 2.6.3
  (2.6.4 was under a day old and is not taken).
- Security: `body-parser` override floor raised to `>=2.4.0 <3` for
  GHSA-27r3-jxmh-p828 (denial of service via trailing bytes after a
  compressed body; reached through the MCP SDK's `express`, which this stdio
  server never loads). `node-forge` 1.4.0 -> 1.4.2 with a new
  `>=1.4.1 <2` override floor: GHSA-86w9-cpqp-85rv now lists 1.4.1 as
  patched (dev-only, via `@anthropic-ai/mcpb`).
- Override bound: `path-to-regexp@>=8.0.0 <8.4.0` now resolves to
  `>=8.4.0 <9`. Unbounded, a refresh floated `router`'s copy to 9.0.0 outside
  its declared `^8.0.0` range; it stays on 8.4.2.
- Transitive refresh within ranges: `hono` 4.13.14, `ip-address` 10.7.5,
  `postcss` 8.5.32, `qs` 6.17.0, `rollup` 4.65.1, `ignore` 7.0.14,
  `magic-string` 1.4.5, `on-finished` 2.4.2, `@babel/parser` 7.29.11.
  Resolved with `minimum-release-age=2880`: no release under two days old was
  taken.
- Not taken: TypeScript 7, `@types/node` 25/26, `vite` 8.
- `pnpm audit --prod` is clean. `pnpm audit` reports one dev-only advisory
  with no fix to take: `zod` GHSA-mrhx-c7xc-m3w5 (patched only in 4.6.6) on
  the zod 3.25.76 copy that `@anthropic-ai/mcpb` 2.1.2 requires (`^3.25.67`).
  It is not in the npm package or the `.mcpb`. The `braces` advisory is no
  longer reported.

## v1.2.16 (2026-10-22) — Biome 2.6

- Dev tooling: `@biomejs/biome` 2.5.15 -> 2.6.2. Biome 2.6 formats Markdown
  and YAML by default; `biome.json` turns both formatters off, so the formatted
  file set is unchanged (TypeScript, JavaScript, JSON). Schema URL migrated.
  Taken before the one-day release age on the owner's instruction; nothing
  else in the lockfile moved.
- v1.2.15 was never tagged or published; this release includes its changes.
- eMudhra CA key compromise: Node 24.22.1 (2026-10-21) rejects chains through
  the compromised keys (nodejs/node#66871) and ships NSS 3.131.1 roots. CI
  uses `24.x` and `.node-version` is `24`, so both pick it up without a pin
  change. `pnpm audit` is otherwise unchanged (`node-forge`, `braces`).

## v1.2.15 (2026-10-21) — Dependency majors: chalk 6, Vitest 5

- Runtime: `chalk` 5.6.2 -> 6.0.1 (specifier `^6.0.1`). Chalk 6 requires
  Node 22 and removes no API this server uses (`blue`, `cyan`, `green`,
  `magenta`, `yellow`); the packed `.mcpb` passes `pnpm verify:mcpb`.
- Dev tooling: `vitest` and `@vitest/coverage-v8` 4.1.11 -> 5.0.5, `oxlint`
  1.88.0 -> 1.89.0. `vite` stays on 7 (Vitest 5 needs Vite 6.4 or later); the
  override stays `>=7.3.6 <8`. All 357 tests pass unchanged.
- Transitive refresh within ranges: `fast-uri` 3.1.9, `ignore` 7.0.13, `jose`
  6.2.13, `postcss` 8.5.31, `qs` 6.16.1, `rollup` 4.64.12. Resolved with
  `minimum-release-age=1440`: no release under a day old was taken.
- Not taken: TypeScript 7 (the compiler stays on `~6.0`), `@types/node` 25/26
  (the types follow the Node 24 runtime; Dependabot now ignores its majors),
  `vite` 8.
- v1.2.14 was never tagged or published; this release includes its changes.
- `pnpm audit --prod` is clean. The two dev-only advisories with no patched
  release remain: `node-forge` (GHSA-86w9-cpqp-85rv, via `@anthropic-ai/mcpb`
  2.1.2, still the newest) and `braces` (GHSA-vfj7-8cjw-p6xm, via `shx`).
  Neither is in the npm package or the `.mcpb`. The `node-forge` flaw is in RSA
  signature verification and is unrelated to the October 2026 eMudhra CA key
  compromise; the `.mcpb` is not signed.
- eMudhra CA key compromise: Node's bundled root store (Node 24.22.0 included)
  still trusts emSign ECC Root CA - G3. This server makes no network
  connections, so it is not exposed. pnpm fetches over Node's TLS, but a
  `--frozen-lockfile` install checks every tarball against the lockfile's
  integrity hash.

## v1.2.14 (2026-10-15) — Dependency updates

- Runtime: `@modelcontextprotocol/sdk` 1.31.0 -> 1.32.1 (specifier `^1.32.1`;
  its declared `hono` and `@hono/node-server` ranges are unchanged, so the
  existing override floors still bind), `zod` 4.6.5 -> 4.6.7.
- Dev tooling: `oxlint` 1.86.0 -> 1.88.0, `@types/node` 24.19.1 -> 24.19.2,
  `vite` 7.3.6 -> 7.3.7 (specifier `^7.3.7`; the override stays `>=7.3.6 <8`).
- Transitive refresh within ranges: `hono` 4.13.13, `@hono/node-server` 2.1.5,
  `express` 5.3.0 (with `content-disposition` 2.0.1), `express-rate-limit`
  8.7.1, `ip-address` 10.7.4, `nanoid` 3.3.20, `postcss` 8.5.30, `rollup`
  4.64.6, `resolve` 1.22.13, `ignore` 7.0.12. Resolved with
  `minimum-release-age=1440`: no release under a day old was taken.
- No major bumps: TypeScript stays on `~6.0`; `@types/node` stays on 24;
  `vitest`/`@vitest/coverage-v8` 5, `vite` 8 and `chalk` 6 are left for their
  own changes.
- `pnpm audit --prod` is clean. `pnpm audit` reports two dev-only advisories
  with no patched release: `node-forge` (GHSA-86w9-cpqp-85rv, via
  `@anthropic-ai/mcpb`) and, new, `braces` (GHSA-vfj7-8cjw-p6xm, patched
  versions `<0.0.0`, via `shx` > `shelljs` > `fast-glob` > `micromatch`). Neither
  is in the npm package or the `.mcpb`.

## v1.2.13 (2026-10-02) — Working .mcpb bundle, TypeScript 6, dependency and security updates

- **`.mcpb` bundle fixed. Every bundle published before this one, v1.2.0 to
  v1.2.12, fails to start: install the v1.2.13 bundle to replace it.** The
  packer stores each symlink as a copy of its target, and the build staged
  dependencies in pnpm's symlinked layout, so the packed bundle held each
  top-level package without its own dependencies. Extracted and started with
  Node, the server in all ten published bundles exits with
  `ERR_MODULE_NOT_FOUND` (`Cannot find package 'zod-to-json-schema'`). The
  build now installs production dependencies with pnpm's hoisted node linker
  (a flat `node_modules` of real directories). The bundle holds the same 93
  package versions and goes from 14.9 MB and 8,797 files (v1.2.12) to 3.9 MB
  and 2,373 files. pnpm's state files and command shims, which record paths
  of the build machine, are no longer packed. The npm package (`npx -y
  yggdrasil-mcp`) and the Claude Code / Cowork plugin, which runs it, were
  not affected.
- Bundle check: `scripts/verify-mcpb.mjs` (`pnpm verify:mcpb`) runs at the end
  of every `.mcpb` build, locally and in the release job, and deletes a bundle
  that fails. It extracts the archive into a temporary directory with no
  `node_modules` above it, checks the contents (no environment or `*.local`
  file, no build-machine paths, production dependencies only), starts the
  server as the manifest's `mcp_config` says and completes an MCP `initialize`
  and `tools/list`. It runs the extracted bundle under Node; it does not
  install it into Claude Desktop.
- TypeScript 5.9.3 -> 6.0.3, pinned `~6.0`. The tsconfig states the options
  whose defaults changed in 6.0 (`types: ["node"]`, `lib: ["ES2024"]`) and
  turns on `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`,
  `verbatimModuleSyntax` and `isolatedModules`. Source changes are type-level:
  43 optional properties declared `| undefined`, and 19 index-signature reads
  written with brackets (`process.env['NAME']`). The package's exported entry
  point still exports no types.
- Security: `fast-uri` 3.1.8 (GHSA-hrr3-gc8f-f4qj) and `ip-address` 10.7.2
  (GHSA-j6r3-76f7-8jcv, GHSA-h3mg-xc3c-68pw), both by raising the override
  floor. `pnpm audit --prod` is clean. `pnpm audit` still reports `node-forge`
  (GHSA-86w9-cpqp-85rv): no patched release exists, and it reaches the tree
  only through the dev-only bundle packer.
- Dependencies, within their majors: `@modelcontextprotocol/sdk` ^1.31.0,
  `zod` ^4.6.5, `@biomejs/biome` 2.5.15, `oxlint` 1.86.0, `lint-staged`
  17.6.0, and an in-range refresh (`hono` 4.13.12, `@hono/node-server` 2.1.3).
  The unused `wrangler` devDependency is removed, with the `undici`, `sharp`
  and `ws` overrides that existed only for it. Not taken (majors): chalk 6,
  typescript 7, vite 8, vitest and @vitest/coverage-v8 5, @types/node 26.
- CI: `actions/checkout` v7, `actions/setup-node` v7 and
  `gitleaks/gitleaks-action` v3. From v7, setup-node no longer exports a
  placeholder `NODE_AUTH_TOKEN`; the publish job sets none and `npm publish`
  uses the token from its OIDC exchange.
- Public-content gate: `pnpm public:check`, part of `pnpm check`, the
  pre-commit hook and CI, fails when a tracked file carries a personal home
  path, a secret-manager reference that is not a placeholder, a private host
  or server name, or a private identifier, email address or organisation name
  (the last three compared by SHA-256 hash). `RELEASE_RUNBOOK.md` now reads
  its credentials from three environment variables, with a tracked template
  (`.env.release.example`) and an untracked file for the real bindings.
  Organisation-internal detail is removed from the tracked files, including
  the internal announcement copy `mcpb/SLACK_POST.md`.
- R2 retention prune is a tested script, `scripts/r2-prune.sh`: dry run by
  default, `--apply` deletes, and only versioned release file names are ever
  candidates (the previous runbook filter also listed `install.html`).
- `mcpb/install.html` loads its fonts from `assets.henrychong.com`.
- Tests no longer write into the developer's real plans directory: every run
  gets a throwaway `YGGDRASIL_PLANS_DIR`, with a guard test.
- Formatting: `biome check` replaces `biome format` in the scripts and
  lint-staged, so imports are organised as well as formatted.
- No change to tool names, inputs or outputs.

## v1.2.12 (2026-10-02) — Lint config repair, stricter type checks, working Dockerfile

- Lint: the Oxlint config was named `oxlint.json`, which Oxlint does not
  auto-discover, so only default rules ran. It is now `.oxlintrc.json` with the
  `typescript`, `unicorn` and `oxc` plugins listed and the `style` category off.
  Findings fixed: test assertions now state the expected error, optional
  manifest fields are asserted unconditionally, shadowed locals renamed.
- Type checks: `noUncheckedIndexedAccess`, `noImplicitReturns` and
  `noImplicitOverride` enabled. Three sites gained explicit checks that throw
  a clear error where a `TypeError` was thrown before
  (`sequential_thinking` with no content block; a branch with no thought list).
  Published `.d.ts` files are unchanged.
- Errors: invalid-JSON errors in `planning.ts` carry the original `SyntaxError`
  as `cause`.
- `@types/node` moved from `^25` to `^24` to match the Node 24 runtime line.
- Dockerfile rewritten: the previous file was a relic of the upstream fork and
  could not build. Now `node:24-alpine`, two stages, pinned Corepack, non-root
  user, stdio entrypoint; built and exercised locally.
- Pre-commit hook scans staged changes with gitleaks before lint-staged.
- No change to tool names, inputs or outputs.

## v1.2.11 (2026-09-11) — Dependency security sweep + override hygiene

- Security (13 advisories cleared, `pnpm audit` now clean): `hono` floor
  raised to `>=4.13.5 <5` (GHSA-gqvv-2mrq-wpjv, GHSA-g6gw-c38x-mqfc,
  GHSA-crvj-82cr-hjcx); `fast-uri` to `>=3.1.6 <4` (GHSA-f65p-4m7j-42xc,
  GHSA-jqff-g426-hqxp, GHSA-fph4-wmhf-6fwf, GHSA-5jgf-p345-68v8); `sharp`
  to `>=0.35.4 <0.36` (GHSA-rgj7-g3m4-5g8c); the dead selector override
  `qs@>=6.11.1 <=6.15.1` replaced by `qs: ">=6.16.0 <7"`
  (GHSA-4mjr-xmp4-gh2g, GHSA-x5fp-wj9c-mxmx); new `nanoid: ">=3.3.18 <4"`
  (GHSA-2v37-7h3g-55p8); vitest/@vitest/mocker moved to 4.1.11
  (GHSA-82fw-gwwq-j7x9).
- Override hygiene: removed the dead `@isaacs/brace-expansion` override (no
  lockfile match); added a `<MAJOR+1` ceiling to the five unbounded floors
  (`@hono/node-server`, `picomatch`, `body-parser`, `sharp`, `ws`) so an
  override can never float a transitive across a major. Bounding alone did
  not move any resolution — every one already sat below its new ceiling.
- In-range sweep (`pnpm update`, never `--latest`): zod 4.6.2,
  @biomejs/biome 2.5.13, lint-staged 17.5.1, oxlint 1.82.0, vitest and
  @vitest/coverage-v8 4.1.11, @types/node 25.9.6.
- oxlint 1.82.0 adopted with lint green at zero warnings and **no rule
  disabled**: its `no-unused-vars` no longer honours `argsIgnorePattern`
  for a destructured parameter binding, so `persistence.ts` now hoists the
  `_sortKey` omit into the function body instead of the map parameter.
- `wrangler` exact pin 4.119.0 → 4.131.0 (R2 release tooling invoked from
  `RELEASE_RUNBOOK.md`).
- Deliberately NOT taken (majors): chalk 6, typescript 7, vite 8, vitest 5
  and @vitest/coverage-v8 5, @types/node 26.

## v1.2.10 (2026-08-07) — v1.2.9 release repair

- Completes the v1.2.9 release: the `v1.2.9` tag pointed at a commit whose
  CI failed (cowork-plugin `plugin.json` still stamped 1.2.8 — the parity
  test caught it), so no package was built or published. `v1.2.9` is a DEAD
  TAG — do not reuse or ship it. No functional changes beyond v1.2.9's.
- Release-process guardrails added to CLAUDE.md: the four version surfaces,
  and `pnpm test` required before tagging (`pnpm check` does not run tests).

## v1.2.9 (2026-08-07) — Security overrides + minor/patch dependency updates (DEAD TAG — never shipped)

- Security (Dependabot alerts closed): `fast-uri` override floor raised to
  `>=3.1.5 <4` (high, locked 3.1.5); `hono` override raised AND bounded to
  `>=4.12.34 <5` (medium, locked 4.13.1 — the previous bare `>=4.12.28`
  could float transitives across majors).
- Dev minors/patches: @biomejs/biome 2.5.7, lint-staged 17.3.0,
  oxlint 1.77.0, wrangler 4.119.0.
- Deliberately NOT taken (majors): chalk 6, @types/node 26, vite 8,
  typescript 7 (ecosystem-blocked — typescript-eslint + astro toolchain).

## v1.2.8 (2026-07-29) — Dependabot grouped updates

CI-config-only release; no runtime/source changes.

- `.github/dependabot.yml`: added `groups:` — minor/patch npm bumps now arrive
  as one combined PR per bucket (dev-dependencies / prod-dependencies) instead
  of one PR per package; GitHub Actions bumps grouped into a single PR.
  Majors deliberately stay individual PRs (held TS 7 / @types/node 26 majors
  keep their per-package review).

## v1.2.7 (2026-07-28) — Dependency maintenance: minor/patch sweep + 22 advisories cleared

Routine dependency maintenance pass. Resolves every open Dependabot advisory and refreshes the dependency set to current minor/patch versions. No runtime/source changes.

> **Release note:** v1.2.6 was merged to `main` but never tagged or published — the last published release was v1.2.5. v1.2.7 is cumulative and includes everything from v1.2.6; the v1.2.6 tag simply does not exist.

### Changed

- **Runtime:** `@modelcontextprotocol/sdk` ^1.29.0 → ^1.30.0 (required for the `@hono/node-server` fix — 1.30.0 widens its declared range to `^1.19.9 || ^2.0.5`, so pinning the patched 2.x line no longer violates the SDK's own constraint).
- **Dev dependencies (minor / patch):**
  - `@biomejs/biome` 2.4.16 → 2.5.5 (minor)
  - `@types/node` 25.9.1 → 25.9.5 (patch — deliberately held on 25.x to match `engines: node >=24`)
  - `@vitest/coverage-v8` 4.1.8 → 4.1.10 (patch)
  - `lint-staged` 17.0.7 → 17.2.0 (minor)
  - `oxlint` 1.68.0 → 1.76.0 (minor)
  - `semver` 7.8.2 → 7.8.5 (patch)
  - `vitest` 4.1.8 → 4.1.10 (patch)
  - `wrangler` 4.98.0 → 4.114.0 (minor, exact pin)
  - `vite` — **added** as a direct devDependency at ^7.3.6 (see Fixed)

### Security (pnpm.overrides)

All 22 open Dependabot advisories resolved. Resolved versions: `fast-uri` 3.1.4, `hono` 4.12.32, `@hono/node-server` 2.0.12, `body-parser` 2.3.0, `undici` 7.29.0, `sharp` 0.35.3, `vite` 7.3.6, `esbuild` 0.28.1, `ws` 8.21.1.

- **`fast-uri` `>=3.1.4 <4`** (2 HIGH, transitive via `ajv` ← MCP SDK) — host confusion via literal backslash authority and via failed IDN canonicalisation. Major bound retained so it cannot float outside `ajv`'s declared `^3`.
- **`hono` `>=4.12.28`, `@hono/node-server` `>=2.0.5`, `body-parser` `>=2.3.0`** (9 advisories, transitive via the MCP SDK's HTTP stack) — JSX escaping bypass in `cx()`, per-request context bleed in `hono/jsx`, API Gateway v1 repeated-header drop, `serve-static` path traversal on Windows, invalid-limit DoS, plus the pre-4.12.25 cluster.
- **`undici` `>=7.28.0 <8`** (6 advisories, 2 HIGH; dev-only, transitive via `wrangler → miniflare`). **The upper bound is load-bearing:** `miniflare` pins `undici` at exactly `7.28.0`, and an unbounded `>=7.28.0` override silently floated the tree to undici 8.9.0 — a transitive major outside miniflare's expectation. Bounded to the 7.x line.
- **`sharp` `>=0.35.0`** (HIGH; dev-only, transitive via `wrangler → miniflare`).
- **`ws` `>=8.21.1`** (replaces the narrower `ws@>=8.0.0 <8.20.1` range key).
- **`vite` `>=7.3.6 <8`, `esbuild` `>=0.28.1 <0.29`** (dev-only) — `server.fs.deny` bypass on Windows alternate paths (HIGH), launch-editor NTLMv2 hash disclosure, esbuild dev-server arbitrary file read.

### Fixed

- **`vite` pnpm override was silently inert.** `vite` reached the tree only as an auto-installed *peer* of `vitest`, and pnpm overrides do not apply to auto-installed peers — the `^7.3.2` override was ignored and resolution stayed pinned at 7.3.2, leaving both vite advisories unfixable by override alone. `vite` is now declared as a direct devDependency so the override binds.

### Notes

- Held back deliberately (majors): `typescript` 7.x, `@types/node` 26.x, `chalk` 6.x, `vite` 8.x, and the GitHub Actions majors (`actions/checkout` 7, `actions/setup-node` 7, `gitleaks/gitleaks-action` 3).
- `wrangler` is **not** an unused devDependency despite having no config file or script reference — `RELEASE_RUNBOOK.md` invokes `pnpm exec wrangler r2 object delete` for R2 release operations. Kept and bumped.
- Version is duplicated in four files (`package.json`, `index.ts`, `mcpb/manifest.json`, `cowork-plugin/.claude-plugin/plugin.json`) — all four bumped.
- Verified before release: oxlint clean, biome format clean, `tsc --noEmit` clean, build OK, **235 tests passing**, mcpb manifest schema valid, `pnpm install --frozen-lockfile` clean.

## v1.2.6 (2026-06-04) — Dependency maintenance: minor/patch sweep + security overrides

Routine dependency maintenance pass. Dev-dependency minor/patch bumps plus pnpm overrides for three transitive security advisories. No runtime/source changes.

### Changed

- **Dev dependencies (minor / patch):**
  - `@biomejs/biome` 2.4.15 → 2.4.16 (patch)
  - `@vitest/coverage-v8` 4.1.5 → 4.1.8 (patch)
  - `lint-staged` 17.0.5 → 17.0.7 (patch)
  - `oxlint` 1.66.0 → 1.68.0 (minor)
  - `semver` 7.8.0 → 7.8.2 (patch)
  - `vitest` 4.1.5 → 4.1.8 (patch)
  - `wrangler` 4.93.0 → 4.98.0 (minor, exact pin)

### Security (pnpm.overrides)

- **`tmp`** override bumped `^0.2.4` → `^0.2.6` — GHSA-ph9p-34f9-6g65 (HIGH, path traversal via unsanitized prefix/postfix; transitive via `@anthropic-ai/mcpb → @inquirer/prompts → @inquirer/editor → external-editor → tmp`). 0.2.5 was still vulnerable; patched range starts at 0.2.6.
- **`ws`** override added `"ws@>=8.0.0 <8.20.1": ">=8.20.1"` — GHSA-58qx-3vcg-4xpx (MODERATE, uninitialized memory disclosure; transitive via `wrangler → miniflare → ws`).
- **`qs`** override added `"qs@>=6.11.1 <=6.15.1": ">=6.15.2"` — GHSA-q8mj-m7cp-5q26 (MODERATE, remotely triggerable DoS; transitive via `@modelcontextprotocol/sdk → express → qs`).
- **`hono`** override floor bumped `>=4.12.14` → `>=4.12.21`.
- `pnpm audit`: **0 known vulnerabilities** after the sweep.

### Deferred

- **`typescript` 5.9.3 → 6.0.3** — MAJOR. Deferred to a dedicated upgrade session (out of scope for a routine minor/patch sweep), consistent with prior passes.

### Notes

- Version synced across `package.json`, `index.ts`, `mcpb/manifest.json`, `cowork-plugin/.claude-plugin/plugin.json`, and this file.
- Subsumes Dependabot PRs #52 (semver), #54 (wrangler), #55 (oxlint), #56 (biome) — each goes equal-or-further than the bot's proposed version.

## v1.2.5 (2026-05-27) — Install page: tiny `.mcpb` icon → proper wordmark logo

The v1.2.4 fix pointed the install.html header image at the .mcpb's bundled 256×256 icon (a stylised "Y" symbol). Visually too small/abstract for a landing-page hero — readers couldn't tell what the product is from the icon alone.

### Changed

- **`mcpb/install.html`** — header image switched from `yggdrasil-mcp-icon.png` to `yggdrasil-mcp-logo-readme.png` (1200×654 wordmark logo at `assets.henrychong.com/yggdrasil/yggdrasil-mcp-logo-readme.png`, 1.3 MB). Alt text updated from "Yggdrasil icon" to "Yggdrasil — Reasoning Orchestration MCP". CSS swapped from forced 96×96 square + 18px border-radius to natural-aspect `max-width: 360px; width: 100%; height: auto; display: block; margin: 0 auto`.
- **R2 cleanup**: deleted the stray `assets.henrychong.com/yggdrasil/yggdrasil-mcp-icon.png` upload (was a v1.2.4 misstep — the .mcpb bundle keeps its own internal `mcpb/icon.png` for the Claude Desktop install dialog; that doesn't need to be hosted on R2 separately).

### Notes

- The full-res `yggdrasil-mcp-logo.png` (2816×1536, 7.4 MB) remains on R2 as the hi-res master for marketing collateral; the README variant is the right pick for the install page (better page-load time, same brand mark).
- The .mcpb bundle still references `icon.png` (relative path) for the Claude Desktop install dialog metadata via `mcpb/manifest.json` icon field — that path is internal to the .mcpb and unaffected.

## v1.2.4 (2026-05-27) — Install page icon → absolute URL on assets.henrychong.com

Tiny follow-up to v1.2.3: the install.html landing page referenced the icon via a relative path (`src="icon.png"`), which only resolves inside the .mcpb bundle. When the same install.html was served standalone from `packages.henrychong.com/yggdrasil-mcp/install.html`, the icon failed to load (no co-located icon.png on R2).

### Changed

- **`mcpb/install.html`** — `<img src="icon.png">` → `<img src="https://assets.henrychong.com/yggdrasil/yggdrasil-mcp-icon.png">`. Works on both surfaces:
  - **Standalone** (`packages.henrychong.com/yggdrasil-mcp/install.html`) — fetches the icon from the public R2 CDN.
  - **Inside .mcpb** — same absolute URL also works (browser doesn't care about absolute vs relative as long as the URL resolves).
- Uploaded `mcpb/icon.png` (256×256, 7.7 KB) to `assets.henrychong.com/yggdrasil/yggdrasil-mcp-icon.png` to match the existing `/yggdrasil/yggdrasil-mcp-logo*.png` naming convention.

## v1.2.3 (2026-05-27) — Install page typography update

Patched the MCPB install landing page (`mcpb/install.html`, served from `packages.henrychong.com/yggdrasil-mcp/install.html`) to use the same typography stack as henrychong.com — **Inter Variable** (Latin sans) + **Maple Mono NL Variable** (mono for code/pre blocks), both self-hosted. No CJK on this surface (English-only install flow).

### Changed

- **`mcpb/install.html`** — added a `preconnect` to the font host, four `@font-face` blocks (Inter roman + italic, Maple Mono NL roman + italic), body `font-family` chain now leads with Inter, `code, pre` block leads with Maple Mono NL and applies mandatory `font-feature-settings: 'cv01' 1, 'cv32' 1, 'cv33' 1, 'cv34' 1, 'cv35' 1, 'cv36' 1, 'cv37' 1` (cv01 tames Maple Mono NL v7.9's fancy `@` and broken-slash `$`; cv32–cv37 is the official "plain style" italic preset). Inter `font-optical-sizing: auto` set on `body`.
- Aligns the install landing page with the typography of henrychong.com.

### Notes

- The install.html file is bundled into the `.mcpb` artefact at build time AND served separately from `packages.henrychong.com/yggdrasil-mcp/install.html`. Both surfaces pick up the new fonts via the next release.
- WOFF2-only delivery; no TTF fallback (universal browser support since IE11 EOL 2022).
- Single-layer fallback per font: Inter → system stack; Maple Mono NL → `ui-monospace` → system mono. No Google Fonts DR layer (matches `/brand-guidelines` font-hosting doctrine).

## v1.2.2 (2026-05-20) — Dependency & security sweep

Triaged all open Dependabot security alerts (4) and dependency PRs (10). Resolved the 4 security alerts, swept dev-deps to current, bumped GitHub Actions majors, and closed obsolete tracking PRs. Deferred TypeScript 6 major to a dedicated upgrade session.

### Security — Dependabot alerts resolved (4 → 0)

- **GHSA-q3j6-qgpj-74h6 + GHSA-v39h-62p7-jpjc** (HIGH): `fast-uri` → `^3.1.2`. Resolves both the path traversal (alert #34, ≤3.1.0) and host confusion (alert #35, ≤3.1.1) via percent-encoded authority delimiters. Pulled in transitively via `@modelcontextprotocol/sdk`. Landed via PR #37 merge.
- **GHSA-v2v4-37r5-5v8g** (MEDIUM): `ip-address` → `^10.1.1` (resolved to 10.2.0 via pnpm `overrides`). XSS in `Address6` HTML-emitting methods (alert #33). Transitive via `express-rate-limit → @modelcontextprotocol/sdk`; required `pnpm.overrides` because the direct dep range pinned 10.1.0.
- **GHSA-52f5-9888-hmc6** (LOW): `tmp` → `^0.2.4` (resolved to 0.2.5). Arbitrary temp file/dir write via symbolic link `dir` parameter (alert #37). Transitive via `external-editor → @inquirer/editor → @anthropic-ai/mcpb`; required `pnpm.overrides` to escape the legacy `0.0.33` resolution.

### Changed — dev-dependency sweep (batched, replaces PRs #41/#45/#46/#47/#48)

- `@biomejs/biome` 2.4.14 → 2.4.15 (patch)
- `semver` 7.7.4 → 7.8.0 (minor)
- `oxlint` 1.63.0 → 1.66.0 (minor)
- `@types/node` 25.6.1 → 25.9.1 (minor)
- `lint-staged` 16.4.0 → **17.0.5** (MAJOR — requires Node 22.22.1+ and Git 2.32.0+; both satisfied by `engines.node: >=24` and modern Git toolchains. Internal `commander` → `parseArgs` migration is no-op for consumers. `yaml` dependency now optional — we don't use it.)

### Changed — GitHub Actions majors (batched, replaces PRs #43/#44)

- `pnpm/action-setup` v4 → **v6** in all three jobs (`build`, `publish`, `release-mcpb`). v6 adds pnpm v11 support; CI green on PR confirms no input-format regressions for our usage.
- `softprops/action-gh-release` v2 → **v3** in the `release-mcpb` job. v3 migrates the action runtime from Node 20 to Node 24, matching the rest of our CI stack.

### Closed (no-op)

- **PR #38** (Henry's own `claude/confident-dijkstra-bym1P` branch targeting v1.1.5) closed as obsolete — repo is already at v1.2.1 and the proposed bumps are subsumed by this release.
- **PR #29** (`typescript` 5.9.3 → 6.0.3) closed with `defer` reasoning. CI was failing and the branch had merge conflicts; a TS major upgrade deserves its own focused session with test fixes, not a sweep. Dependabot will reopen on the next major refresh if still relevant.

### Notes

- All 4 Dependabot security alerts confirmed resolved on next-scan dismissal.
- `pnpm.overrides` is the load-bearing mechanism for the `ip-address` + `tmp` fixes — they sit deep enough in the tree that a top-level `pnpm up` cannot reach them without the override hint. The `rm -f pnpm-lock.yaml && pnpm install` re-resolve was required (pnpm's cached resolutions ignore newly-added overrides).
- CodeQL: 0 open alerts. Secret scanning: 0 open alerts.

---

## v1.2.1 (2026-05-20) — OIDC publish migration + hardening

Driven by Codex auto-PR-review + parallel `/simplify` + `/security-review` + `/codex` reviews on the OIDC migration branch. Substantive findings landed in this branch before merge; lower-priority findings documented for follow-up.

### Hardening — security

- **Cache-poisoning defense**: dropped `cache: 'pnpm'` from `publish` (has `id-token: write`) and `release-mcpb` (has `contents: write`) jobs. A pnpm cache populated by lower-trust PR workflows could leak malicious tarballs that execute via lifecycle scripts under elevated privileges on a later tagged release. Defense-in-depth: `pnpm install --frozen-lockfile --ignore-scripts` in both privileged jobs.
- **Pinned `@anthropic-ai/mcpb` to exact `2.1.2`** as devDep. `build-mcpb.sh` now invokes via `pnpm exec mcpb` (lockfile-resolved) instead of `npx -y @anthropic-ai/mcpb@^2.1.0` (live semver fetch at build time). Eliminates a supply-chain surface where a malicious 2.1.x patch could alter built artefacts.
- **Latest-pointer .sha256 sidecars** now reference `yggdrasil-mcp-latest.{mcpb,zip}` in body (was: copied versioned sidecar verbatim). `shasum -a 256 -c yggdrasil-mcp-latest.mcpb.sha256` after downloading the latest pointer now succeeds.

### Hardening — correctness

- **Cowork plugin pins runtime version**: `cowork-plugin/.mcp.json` source uses `npx -y yggdrasil-mcp` (resolves to `@latest` for local dev). `build-cowork-plugin.sh` substitutes to `yggdrasil-mcp@${VERSION}` at build time so the shipped `.zip` is reproducible — a `v1.2.1-rc.0` plugin won't accidentally run the stable npm `latest` after upload.

### Hardening — efficiency / cleanup

- **SHA256SUMS aggregation reuses build-script sidecars**: build scripts already emit per-artefact `.sha256` sidecars; the workflow's aggregate step now concats them instead of re-running `shasum`. Dropped redundant per-dir `dist-{mcpb,cowork}/SHA256SUMS` (byte-identical to existing sidecars).
- **Artefact paths derived from `$GITHUB_REF`** instead of fragile `ls` glob.
- **`r2_put` bash helper** consolidates 9× near-identical `aws s3 cp` calls. ~30 lines → ~12.

### Added — operations docs

- **`RELEASE_RUNBOOK.md`**: happy-path release procedure, per-channel verification commands, six failure-mode scenarios with concrete rollback steps (npm dist-tag rollback, R2 latest-pointer repoint, GitHub Release retraction, organisation plugin re-upload, OIDC config drift, emergency token fallback).

### Deferred (separate PRs)

- Redundant `pnpm build` across 3 jobs — artifact-passing refactor for marginal ($0.50/yr) savings, not blocking
- `release-mcpb: needs: [build, publish]` to serialize the two distribution legs — re-analysis: `.mcpb` is self-contained (bundles `dist/`); the `.zip` plugin's `npx -y yggdrasil-mcp@<version>` pin now eliminates the cross-channel divergence concern that motivated this finding. Partial-release scenarios are now covered by the `RELEASE_RUNBOOK.md` rollback procedures.
- `claude plugin validate --strict` in CI — requires claude CLI install pattern in CI, not blocking. Manifest validation tests already catch the common drift patterns.
- Pre-release detection via `semver.prerelease()` instead of `*-*` glob — the `*-*` pattern is industry-standard for npm publish workflows; adding `semver` devDep for marginal idiomatic gain not worth the cost.

### OIDC migration core (the original work)

Investigation during v1.2.0 release surfaced that `NPM_TOKEN` had been silently failing since ~v1.1.3 (2026-04-15); npm registry was stuck at v1.1.2 for ~5 weeks. Migrating to OIDC trusted publishing eliminates token rotation entirely. Tagging v1.2.1 (rather than retrying v1.2.0) because npm publish is immutable — v1.2.0 attempts cannot be re-issued.

`.github/workflows/ci-cd.yml` `publish` job:
- Authenticates to npm via OIDC trusted publisher (configured on npmjs.org) instead of `NODE_AUTH_TOKEN` / `NPM_TOKEN` secret
- Adds `--provenance` flag to `npm publish` → Sigstore-signed SLSA build attestation; "Verified" badge on npmjs.org package page
- Pre-release versions (containing `-`, e.g. `1.2.1-rc.0`) publish under `next` dist-tag instead of `latest` — protects `npm install yggdrasil-mcp` consumers
- Switched from `npm install` (with the `rm -rf node_modules && rm -f package-lock.json` anti-pattern that defeated lockfile integrity) to `pnpm install --frozen-lockfile --ignore-scripts`
- Removed redundant `chmod +x dist/*.js` step — `pnpm build` already handles it via `shx chmod +x dist/*.js`
- Eliminates the long-lived `NPM_TOKEN` secret. OIDC tokens are short-lived (≤1 hour), scoped to one workflow run, and validated against the Trusted Publisher config on npmjs.org
- npm package access switched to "Require two-factor authentication and disallow tokens (recommended)" — closes the attack vector entirely

### Sidebar — npm registry gap

v1.1.3, v1.1.4, and v1.2.0 had successful CI runs but failed silently at the npm publish step (auth error returned 404). npm registry consequently sat at v1.1.2 for the entire period. Functional MCP server logic was identical across 1.1.2 → 1.2.0 (no tool behaviour changes; packaging-only deltas), so downstream consumers were unaffected at runtime — just running on an older version string. v1.2.1 closes the gap.

---

## v1.2.0 (2026-05-20)

### Added — Multi-surface distribution to Claude Desktop, Cowork, and Code

Yggdrasil now ships in **two complementary formats** alongside the existing npm distribution:

1. **`.mcpb` (Claude Desktop Extension)** — one-click install in Claude Desktop. Distributed via a Claude Teams workspace allowlist (org admin upload) AND public download at `packages.henrychong.com`.
2. **`.zip` (Claude Code / Cowork plugin)** — bundled stdio MCP server packaged per Anthropic's plugin spec (`.claude-plugin/plugin.json` + `.mcp.json`). Distributed via a Claude Teams workspace plugin upload AND public download at `packages.henrychong.com`.
3. **npm (`npx -y yggdrasil-mcp`)** — unchanged, for Claude Code CLI / programmatic consumers.

Mobile / pure-web Cowork remain architecturally out of scope (stdio MCP cannot reach those surfaces).

### Repo changes

- New `mcpb/` directory: `manifest.json` (MCPB manifest_version 0.3), `icon.png`, `README.md`, `install.html` (external download page), `SLACK_POST.md` (launch copy; removed from the repo in a later release)
- New `cowork-plugin/` directory: `.claude-plugin/plugin.json` (Anthropic plugin manifest), `.mcp.json` (stdio MCP config with `${CLAUDE_PLUGIN_ROOT}`), `README.md`
- New `scripts/build-mcpb.sh` — compile → stage → pack via `@anthropic-ai/mcpb@^2.1.0` → SHA256
- New `scripts/build-cowork-plugin.sh` — stages `.claude-plugin/plugin.json` + `.mcp.json` + `README.md` only (no bundled server runtime) → invalid-character pre-flight check → ZIP → assert <45 MB → SHA256. **Architecture matches Anthropic's reference plugins:** `.mcp.json` invokes `npx -y yggdrasil-mcp` at runtime; npm fetches the server on first use, auto-updates on each run. Resulting bundle is ~2.5 KB. The earlier attempt to bundle `server/dist/` + production `node_modules` was rejected by Cowork's plugin upload validator even with `--node-linker=hoisted` and full pnpm-metadata scrub, suggesting the validator rejects ALL paths under `node_modules/@*` not just pnpm-specific layouts — matches Anthropic's documented best practice of using `npx` / `uvx` rather than bundling
- New `pnpm` scripts: `build:mcpb`, `build:cowork-plugin`, `build:dist` (both), `validate:mcpb`
- Extended `.github/workflows/ci-cd.yml`: new `release-mcpb` job triggers on `v*` tags, builds **both** `.mcpb` and `.zip`, attaches to GitHub Release with combined `SHA256SUMS`, uploads versioned + `-latest` pointers + checksums to R2
- New `.github/dependabot.yml` ecosystem `github-actions` — weekly SHA-pinning of CI actions
- New tests: `__tests__/mcpb-manifest.test.ts` (17 assertions on MCPB manifest), `__tests__/cowork-plugin-manifest.test.ts` (16 assertions on plugin.json + `.mcp.json` + filesystem layout per Anthropic spec warning)

### Security

- `@anthropic-ai/mcpb` pinned to `^2.1.0` in `.mcpb` build script (defends against package hijack)
- `wrangler@4.93.0` added as devDep for local R2 operations
- Production install in both build scripts runs with `--ignore-scripts` (defends against malicious postinstall hooks)
- `SHA256SUMS` published alongside both `.mcpb` and `.zip` on both GitHub Release and R2 for tamper detection
- The release upload token is limited to the release bucket
- GitHub tag protection rule pending — will restrict `v*` tag creation to admin role
- Dependabot ecosystem `github-actions` added — weekly SHA-pin auto-bumps for CI workflow

### Distribution paths matrix

| Audience | Surface | Path | Mechanism |
|---|---|---|---|
| Claude Teams workspace members | Claude Desktop | A | Org admin uploads `.mcpb`; one-click install |
| Claude Teams workspace members | Claude Cowork (desktop) | B | Org admin uploads `.zip`; auto-install |
| External / community | Claude Desktop | C | Direct download from `packages.henrychong.com` |
| Command line | Claude Code | D | `npx -y yggdrasil-mcp` (unchanged) |

---

## v1.1.4 (2026-05-07)

### Dependencies

Routine minor/patch dependency bumps. Supersedes open Dependabot PRs #28, #32, #34, #35.

- `zod` 4.3.6 → 4.4.3 (supersedes Dependabot PR #35)
- `@biomejs/biome` 2.4.12 → 2.4.14 (supersedes Dependabot PR #32)
- `@types/node` 25.6.0 → 25.6.1
- `@vitest/coverage-v8` 4.1.4 → 4.1.5
- `vitest` 4.1.4 → 4.1.5
- `oxlint` 1.60.0 → 1.63.0 (supersedes Dependabot PR #34)
- `hono` override `>=4.12.12` → `>=4.12.14` — security fix for JSX SSR attribute name handling (GHSA-458j-xx4x-4375), supersedes Dependabot PR #28

Deferred (major versions, separate review required):

- `typescript` 5.9.3 → 6.0.3 (Dependabot PR #29)
- `lint-staged` 16.4.0 → 17.0.2

---

## v1.1.3 (2026-04-15)

### Dependencies

Routine minor/patch dependency bumps. No vulnerabilities reported by `pnpm audit`.

- `@modelcontextprotocol/sdk` 1.28.0 → 1.29.0
- `@biomejs/biome` 2.4.9 → 2.4.12
- `@types/node` 25.5.0 → 25.6.0
- `@vitest/coverage-v8` 4.1.2 → 4.1.4
- `oxlint` 1.57.0 → 1.60.0
- `vitest` 4.1.2 → 4.1.4

Deferred (major version, requires separate review):

- `typescript` 5.9.3 → 6.0.2

---

## v1.1.2 (2026-04-12)

### Fixed
- Fix time-bomb test failures in `archivePlans` — replace hardcoded fixture dates with `Date.now()` offsets so tests don't fail as calendar time advances

### CI
- Add gitleaks secret scanning to CI pipeline (fail-fast before install)

---

## v1.1.1 (2026-04-11)

**Security patches — dependabot advisories resolved**

### Security

All patches applied via `pnpm.overrides` (vulnerable packages are transitive-only).

- **hono 4.12.7 → 4.12.12** (via `@hono/node-server` → `@modelcontextprotocol/sdk`) — 5 advisories: cookie prefix bypass (GHSA-r5rp-j6wh-rvv4), cookie name validation in `setCookie()`, IPv4-mapped IPv6 `ipRestriction()` bypass, `serveStatic` repeated-slash middleware bypass, `toSSG()` path traversal
- **@hono/node-server 1.19.11 → 1.19.13** — `serveStatic` middleware bypass
- **vite 7.3.1 → 7.3.2** (via `vitest`) — WebSocket arbitrary file read, `server.fs.deny` query bypass, optimized deps `.map` path traversal
- **picomatch 2.3.1 → 2.3.2 and 4.0.3 → 4.0.4** — ReDoS via extglob quantifiers and method injection in POSIX character classes
- **path-to-regexp 8.3.0 → 8.4.2** (via `express` → `@modelcontextprotocol/sdk`) — DoS via sequential optional groups and multiple wildcards
- **yaml 2.8.2 → 2.8.3** — stack overflow via deeply nested YAML collections

### Dependencies

- Added `pnpm.overrides` entries for `hono`, `@hono/node-server`, `vite`, `picomatch` (with nested `micromatch>picomatch ^2.3.2` for shelljs/fast-glob compat), `path-to-regexp`, and `yaml` to force patched versions across the dependency tree

---

## v1.1.0 (2026-03-15)

**Feature: Symbiotic Plans Integration**

- Add descriptive naming for `deep_planning` sessions: optional `planName` parameter generates `dp-YYYYMMDD-{name}` session IDs
- Clean markdown filenames: `YYYYMMDD-{name}.md` for descriptive plans (strips `dp-` prefix)
- Duplicate name detection: reject collisions on init with clear error message
- Enhanced `list_plans`: pagination (`limit`/`offset`), source filter (`yggdrasil`/`cc`/`all`), Claude Code orphan discovery with title extraction
- New `promote_plan` tool: rename CC plan files to `YYYYMMDD-{name}.md` and add to Yggdrasil index
- New `archive_plans` tool: move old plans to `archive/YYYY/` subdirectory with dry-run support
- Add `toKebabCase()` and `deriveMarkdownFilename()` utilities for filename sanitization
- Add `sessionExists()` for sync duplicate detection
- Add `name` field to `PlanIndexEntry` for display
- Add `optionalNonNegativeNumberSchema` to coercion module
- Path traversal protection for `promote_plan` input validation
- Guaranteed index persistence via `writeIndexStrict()` for `promote_plan`/`archive_plans`
- Backward compatible: existing sessions and random ID format unchanged
- 206 tests (52 new), 97%+ coverage maintained

## v1.0.5 (2026-03-15)

**Dependency updates**

- Update devDependencies:
  - @biomejs/biome 2.4.6 → 2.4.7
  - vitest 4.0.18 → 4.1.0
  - @vitest/coverage-v8 4.0.18 → 4.1.0
  - lint-staged 16.3.3 → 16.4.0
  - oxlint 1.51.0 → 1.55.0 (via Dependabot #14)
  - @types/node 25.4.0 → 25.5.0 (via Dependabot #15)
  - pnpm 10.30.0 → 10.32.1
- Close Dependabot PRs #14, #15
- 154 tests, 97%+ coverage

## v1.0.4 (2026-03-11)

**Dependency updates — security fixes for hono ecosystem**

- Fix 4 security vulnerabilities in transitive hono dependencies:
  - Authorization bypass in Serve Static Middleware (GHSA-wc8c-qw6v-h7f6)
  - SSE Control Field Injection (GHSA-p6xx-57qc-3wxr)
  - Cookie Attribute Injection in setCookie() (GHSA-5pq2-9x2x-5p6w)
  - Middleware Bypass in Serve Static (GHSA-q5qw-h33p-qvwr)
- Update transitive deps: hono 4.11.10 → 4.12.7, @hono/node-server 1.19.9 → 1.19.11
- Update devDependencies:
  - @biomejs/biome 2.4.5 → 2.4.6
  - @types/node 24.11.0 → 25.4.0
  - lint-staged 16.2.7 → 16.3.3
- Close 4 Dependabot PRs (#10–#13) superseded by direct updates
- 154 tests, 97%+ coverage

## v1.0.3 (2026-03-04)

**Dependency updates and README logo**

- Update all dependencies to latest:
  - @modelcontextprotocol/sdk 1.26.0 → 1.27.1
  - @biomejs/biome 2.4.2 → 2.4.5
  - @types/node 24.10.13 → 24.11.0
  - oxlint 1.48.0 → 1.51.0
- Add project logo to README (hosted on assets.henrychong.com CDN)
- Close 4 Dependabot PRs (#5–#8) superseded by direct updates
- 154 tests, 97%+ coverage

## v1.0.2 (2026-03-04)

**Security fix**

- Fix rollup CVE-2026-27606 (high — arbitrary file write via path traversal)
- Bump transitive rollup dependency 4.57.1 → 4.59.0 via lockfile update
- Resolve last open Dependabot alert (#9)

## v1.0.1 (2026-02-19)

**Documentation fixes**

- Fix Tech Stack: "OIDC npm publish" → "npm publish on v* tags" (was incorrect)
- Fix roadmap file path to use YYYYMMDD-prefixed filename
- Mark v1.0 roadmap phase as complete
- Update roadmap: remove stale model references
- README: add Node.js version badge
- README: document `list_plans` and `get_plan` tools (were missing)
- README: link Contributing section to CONTRIBUTING.md

## v1.0.0 (2026-02-19)

**Stable release — all dependencies updated to latest**

- Bump to v1.0.0 (stable API, production-ready)
- Update all dependencies to latest versions:
  - chalk 5.3.0 → 5.6.2
  - @biomejs/biome 2.3.15 → 2.4.2
  - oxlint 1.47.0 → 1.48.0
  - semver 7.7.3 → 7.7.4
  - shx 0.3.4 → 0.4.0
- Resolves Dependabot security alerts (ajv CVE-2025-69873, qs)
- Close Dependabot PR #1 (superseded by full update)
- Reorder CI steps: lint → format → typecheck → test → build (fail-fast)
- Rename CI job to "Lint-Format-Typecheck-Test-Build"
- 154 tests, 97%+ coverage

## v0.9.4 (2026-02-19)

**Switch to Node 24 only + ES2024 target**

- Update TypeScript target from ES2022 to ES2024
- Drop Node 20/22 support, require Node >=24
- Remove CI build matrix (was 20.x/22.x/24.x, now 24.x only)
- Upgrade @types/node from ^22 to ^24
- No source code changes required

## v0.9.3 (2026-02-19)

**Public release preparation and CI/CD alignment**

- Make repository public on GitHub (henrychong-ai/yggdrasil-mcp)
- Upgrade GitHub Actions: checkout v4→v6, setup-node v4→v6
- Add concurrency group, job timeouts, top-level permissions, workflow_dispatch
- Use `pnpm install --frozen-lockfile` in CI
- Narrow PR trigger to main branch only
- Add Biome VCS integration block for gitignore-aware CI
- Fix lint-staged: remove md/yml/yaml from biome glob (unsupported formats)
- Move plans directory from `.claude/plans/` to `plans/` at repo root
- Untrack TODO.md from git (gitignore now effective)
- Update project structure in CLAUDE.md

## v0.9.2 (2026-02-13)

**Migrate lint stack from ESLint+Prettier to Oxlint+Biome**

- Replace ESLint 9 (flat config + 9 plugins) with Oxlint (668 built-in rules, 8 native plugins)
- Replace Prettier with Biome formatter (linter disabled, Prettier-compatible settings)
- Remove 12 lint/format devDependencies, add 2 (oxlint, @biomejs/biome)
- Delete `eslint.config.js`, `.prettierrc`, `.prettierignore`, `tsconfig.eslint.json`
- Create `oxlint.json` (plugins: import, promise, node, vitest)
- Create `biome.json` (format + import sorting, linter disabled)
- Update package.json scripts and lint-staged config
- Add `pnpm format:check` step to CI workflow
- 50-100x faster linting, 25x faster formatting

## v0.9.1 (2026-02-11)

**Feature: Session Resumption for deep_planning**

- Add `sessionId` parameter to `deep_planning` tool for switching between multiple planning sessions
- Add `tryResumeSession()` method to `DeepPlanningServer` for loading sessions from JSONL persistence
- Add `loadSession()` method to `PersistenceManager` for reading session state from disk
- Add write-tracking (`track()` + `flush()`) to `PersistenceManager` for race-condition-safe session loading
- Change `processPlanningStep` from sync to async to support disk-based session loading
- Convert fire-and-forget persistence writes to tracked writes (flushed before session loads)
- Backward compatible: `sessionId` is optional, existing workflows unchanged
- 7 new session resumption tests (154 total, 97%+ coverage)

## v0.9.0 (2026-02-07)

**Feature: Hybrid JSONL + Markdown Persistence for deep_planning**

- Add `persistence.ts` module with zero-dependency persistence layer
- Session IDs now use 8-char Base62 cryptographic random IDs (`crypto.randomBytes`)
- Plans directory resolves from CC `plansDirectory` setting chain: env var → project settings → global settings → `~/.claude/plans/`
- JSONL event log appended on every phase transition (crash-safe incremental persistence)
- Markdown plan exported on finalize with `YYYYMMDD-{sessionId}.md` naming
- Atomic JSON index (`yggdrasil-plans-index.json`) for fast listing with write-to-tmp + rename
- Add `list_plans` MCP tool: filter by status (complete/in-progress), keyword search
- Add `get_plan` MCP tool: retrieve by sessionId in markdown or jsonl format
- Index rebuild from JSONL files when index is corrupted or missing
- Fire-and-forget persistence: async writes never block MCP responses
- 37 new persistence tests (147 total, 97%+ coverage)

## v0.8.2 (2026-02-06)

**Fix: Allow session restart in deep_planning**

- Fix `init` being rejected after a completed session (`done` → `init` transition blocked)
- Allow `init` from any state — it always creates a fresh session regardless of current phase
- Add `'init'` to `done` valid transitions for UX guidance in `validNextPhases` output
- 4 new session restart tests, 1 updated test (108 total)

## v0.8.1 (2026-02-06)

**Fix: Step field normalization in deep_planning**

- Fix finalize phase rendering "Step N: undefined" when step objects use non-canonical field names
- Add `normalizePlanStep()` helper that maps common aliases: `action`→`title`, `detail`→`description`, `name`→`title`, `details`/`info`→`description`
- Falls back to "Step N" / "" when no recognized field is present
- 8 new tests for step normalization (101 total)

## v0.8.0 (2026-02-06)

**New Tool: deep_planning**

- Add `deep_planning` MCP tool for structured multi-phase planning sessions
- Planning workflow: init → clarify → explore → evaluate → finalize
- Weighted evaluation scoring (feasibility, completeness, coherence, risk)
- Markdown and JSON plan output formats
- Add `optionalScoreSchema` to coercion utilities for 0-10 score fields
- Add `DeepPlanningServer` class in new `planning.ts` module
- 51 new tests for planning engine (93 total, 97%+ coverage)

## v0.7.5 (2026-02-06)

**Tool Rename**

- Rename MCP tool from `sequentialthinking` to `sequential_thinking` for ecosystem alignment
- 90%+ of public MCP servers use snake_case naming convention
- Move plans to `.claude/plans/` directory with `plansDirectory` setting
- Add `.claude/` and `TODO.md` to `.gitignore`

## v0.7.4 (2026-02-05)

**Security Fix**

- Fix @isaacs/brace-expansion vulnerability (CVE-2026-25547) via pnpm override to 5.0.1

## v0.7.3 (2026-02-05)

**Security Fix + Public Release Preparation**

- Fix @modelcontextprotocol/sdk vulnerability (CVE-2026-25536) - upgrade to 1.26.0
- Add community files: CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md
- Add GitHub issue templates (bug report, feature request)
- Add pull request template with checklist
- Enhance .gitignore with comprehensive patterns
- Remove unused yargs dependency
- Rewrite git history: change author email, redact 1Password references

## v0.7.2 (2026-01-31)

**Documentation & Scaffolding**

- Add LICENSE (MIT with Anthropic + Henry Chong dual copyright)
- Add `.node-version` (24) and `packageManager` field
- Add `exports` field for modern ESM
- Add task integration plan to roadmap
- Update TODO.md with completed items

## v0.7.1 (2026-01-31)

**CI/CD Improvements**

- Upgrade pnpm from 9 to 10
- Use Node 24.x (current LTS) for npm publish
- Rename workflow to `ci-cd.yml` for consistency

## v0.7.0 (2026-01-31)

**Full Lint Skill Compliance + Test Infrastructure**

**New Features:**

- Full lint skill compliance with 6 additional ESLint plugins
- Strict TypeScript checking (strictTypeChecked + stylisticTypeChecked)
- 90% test coverage threshold enforced in CI
- Extracted `coercion.ts` module with comprehensive test suite (23 tests)
- Node 24.x added to CI test matrix

**Technical Changes:**

- `coercion.ts`: Extracted coercion helpers into testable module
- `eslint.config.js`: Full plugin stack (stylistic, import, unicorn, sonarjs, promise, n)
- `tsconfig.eslint.json`: Separate tsconfig for linting (includes test files)
- `vitest.config.ts`: Ironclad-compliant config with 90% thresholds, reporters, timeouts
- `package.json`: TypeScript ^5.7.0, `engines: >=18`, `check` script
- `.github/workflows/ci-cd.yml`: Node matrix expanded to 20.x, 22.x, 24.x

**Code Quality:**

- 37 tests total (14 lib.ts + 23 coercion.ts)
- 98%+ coverage across all metrics
- All strict TypeScript and ESLint rules passing

## v0.6.3 (2026-01-30)

**Initial Fork Release** — First published version to npm

Forked from `@modelcontextprotocol/server-sequential-thinking` v0.6.2 with critical fixes:

**Critical Bug Fix:**

- Fixed Claude Code bug #3084 where MCP parameters are serialized as strings
- Implemented safe `z.preprocess` coercion for boolean and number types
- `"false"` now correctly converts to `false` (was `true` with `z.coerce`)

**Infrastructure:**

- GitHub Actions CI/CD pipeline with OIDC npm publishing
- ESLint 9.x flat config with typescript-eslint
- Prettier 3.x formatting with pre-commit hooks (Husky + lint-staged)
- Vitest 4.x test framework (fixes esbuild vulnerability GHSA-67mh-4wv8-2f99)
- Dependabot weekly dependency updates

**Technical:**

- `coerceBoolean()` and `coerceNumber()` helper functions
- `booleanSchema`, `numberSchema` with `z.preprocess`
- `optionalBooleanSchema`, `optionalNumberSchema` with `.optional()` outside preprocess
