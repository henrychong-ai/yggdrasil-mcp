import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * A pre-release must not move what "latest" means on npm, GitHub or R2.
 *
 * `scripts/release-channel.sh` makes that decision for all three. `scripts/r2-upload.sh` runs here
 * against a fake `aws` that records each call, so nothing leaves the machine.
 */

const channelScript = resolve(process.cwd(), 'scripts/release-channel.sh');
const uploadScript = resolve(process.cwd(), 'scripts/r2-upload.sh');

function channel(...args: string[]) {
  const { status, stdout } = spawnSync('bash', [channelScript, ...args], { encoding: 'utf8' });
  return { status, stdout: stdout.trim() };
}

describe('release-channel.sh', () => {
  it.each(['0.0.1', '2.0.1', '10.20.30'])('%s is stable', (version) => {
    expect(channel(version)).toEqual({ status: 0, stdout: 'stable' });
  });

  it.each(['2.1.0-rc.1', '2.1.0-beta', '2.1.0-0', '2.1.0-rc-1.x'])(
    '%s is a pre-release',
    (version) => {
      expect(channel(version)).toEqual({ status: 0, stdout: 'prerelease' });
    }
  );

  it.each(['', 'v2.1.0', '2.1', '2.1.0-', '2.1.0-rc..1', '2.1.0rc1', '2.1.0+a-b', '2.1.0\n-rc.1'])(
    'refuses %j',
    (version) => {
      expect(channel(version)).toEqual({ status: 1, stdout: '' });
    }
  );

  it('refuses a missing version', () => {
    expect(channel()).toEqual({ status: 1, stdout: '' });
  });
});

const IMMUTABLE = 'public, max-age=31536000, immutable';
const SHORT = 'public, max-age=300';

/** One recorded `aws s3 cp` call. */
const call = (file: string, name: string, type: string, cache: string) =>
  `s3|cp|${file}|s3://packages/yggdrasil-mcp/${name}|--endpoint-url|https://r2.invalid` +
  `|--content-type|${type}|--cache-control|${cache}`;

/** The calls every release makes. */
const versionedCalls = (version: string) => {
  const mcpb = `yggdrasil-mcp-${version}.mcpb`;
  const zip = `yggdrasil-mcp-${version}.zip`;
  return [
    call(`dist-mcpb/${mcpb}`, mcpb, 'application/zip', IMMUTABLE),
    call(`dist-mcpb/${mcpb}.sha256`, `${mcpb}.sha256`, 'text/plain', IMMUTABLE),
    call(`dist-cowork/${zip}`, zip, 'application/zip', IMMUTABLE),
    call(`dist-cowork/${zip}.sha256`, `${zip}.sha256`, 'text/plain', IMMUTABLE),
  ];
};

describe('r2-upload.sh', () => {
  const FAKE_AWS = [
    '#!/usr/bin/env bash',
    '# Test double for the AWS CLI: records its arguments, one call per line.',
    '(IFS="|"; printf "%s\\n" "$*") >> "$AWS_LOG"',
    'case "$4" in *"${AWS_FAIL_ON:-<none>}") exit 1 ;; esac',
    '',
  ].join('\n');

  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'r2-upload-test-'));
    writeFileSync(join(dir, 'aws'), FAKE_AWS);
    chmodSync(join(dir, 'aws'), 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The files a release build leaves behind; the latest sidecars exist for a stable one only. */
  function buildOutput(version: string, stable: boolean): void {
    for (const [folder, extension] of [
      ['dist-mcpb', 'mcpb'],
      ['dist-cowork', 'zip'],
    ] as const) {
      mkdirSync(join(dir, folder));
      writeFileSync(join(dir, folder, `yggdrasil-mcp-${version}.${extension}`), 'bundle');
      writeFileSync(join(dir, folder, `yggdrasil-mcp-${version}.${extension}.sha256`), 'sum');
      if (stable) {
        writeFileSync(join(dir, folder, `yggdrasil-mcp-latest.${extension}.sha256`), 'sum');
      }
    }
    mkdirSync(join(dir, 'mcpb'));
    writeFileSync(join(dir, 'mcpb', 'install.html'), 'page');
    writeFileSync(join(dir, 'SHA256SUMS'), 'sums');
  }

  function upload(version: string, extraEnv: Record<string, string> = {}) {
    const log = join(dir, 'aws.log');
    const { status, stderr } = spawnSync('bash', [uploadScript, version], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${dir}:${process.env['PATH'] ?? ''}`,
        AWS_LOG: log,
        R2_ENDPOINT: 'https://r2.invalid',
        ...extraEnv,
      },
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { status, stderr, calls };
  }

  it('uploads only the versioned files of a pre-release', () => {
    buildOutput('2.1.0-rc.1', false);
    const { status, calls } = upload('2.1.0-rc.1');
    expect(status).toBe(0);
    expect(calls).toEqual(versionedCalls('2.1.0-rc.1'));
  });

  it('uploads the versioned files of a stable release, then everything "latest"', () => {
    buildOutput('2.1.0', true);
    const { status, calls } = upload('2.1.0');
    const latest = 'yggdrasil-mcp-latest';
    expect(status).toBe(0);
    expect(calls).toEqual([
      ...versionedCalls('2.1.0'),
      call('dist-mcpb/yggdrasil-mcp-2.1.0.mcpb', `${latest}.mcpb`, 'application/zip', SHORT),
      call(`dist-mcpb/${latest}.mcpb.sha256`, `${latest}.mcpb.sha256`, 'text/plain', SHORT),
      call('dist-cowork/yggdrasil-mcp-2.1.0.zip', `${latest}.zip`, 'application/zip', SHORT),
      call(`dist-cowork/${latest}.zip.sha256`, `${latest}.zip.sha256`, 'text/plain', SHORT),
      call('SHA256SUMS', 'SHA256SUMS', 'text/plain', SHORT),
      call('mcpb/install.html', 'install.html', 'text/html; charset=utf-8', SHORT),
    ]);
  });

  it('stops at a failed upload, before anything "latest" moves', () => {
    buildOutput('2.1.0', true);
    const { status, calls } = upload('2.1.0', { AWS_FAIL_ON: '2.1.0.zip.sha256' });
    expect(status).not.toBe(0);
    expect(calls).toEqual(versionedCalls('2.1.0'));
  });

  it('uploads nothing when a file is missing', () => {
    buildOutput('2.1.0', true);
    rmSync(join(dir, 'SHA256SUMS'));
    const { status, stderr, calls } = upload('2.1.0');
    expect(status).toBe(1);
    expect(stderr).toContain('missing SHA256SUMS');
    expect(calls).toEqual([]);
  });

  it('uploads nothing for a version it cannot classify', () => {
    buildOutput('2.1', true);
    const { status, calls } = upload('2.1');
    expect(status).not.toBe(0);
    expect(calls).toEqual([]);
  });
});

// The workflow cannot run here, so this only checks that each step asks for the channel.
describe('ci-cd.yml', () => {
  const workflow = readFileSync(resolve(process.cwd(), '.github/workflows/ci-cd.yml'), 'utf8');

  it.each([
    ['npm', 'CHANNEL="$(bash scripts/release-channel.sh "$VERSION")"'],
    ['GitHub', "prerelease: ${{ steps.channel.outputs.channel == 'prerelease' }}"],
    ['R2', 'run: bash scripts/r2-upload.sh "${GITHUB_REF#refs/tags/v}"'],
  ])('the %s step uses the release channel', (_place, line) => {
    expect(workflow).toContain(line);
  });

  it('uploads to R2 only through r2-upload.sh', () => {
    expect(workflow).not.toContain('aws s3');
  });
});
