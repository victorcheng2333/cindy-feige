import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCleanGuiLaunchEnv } from './install-local-build.mjs';

const WORKER_SCRIPT = fileURLToPath(new URL('./install-local-build-worker.sh', import.meta.url));

describe('install-local-build clean GUI launch environment', () => {
  it('keeps basic macOS GUI variables and strips proxy, agent, and pnpm vars', () => {
    const cleaned = buildCleanGuiLaunchEnv({
      HOME: '/Users/tester',
      USER: 'tester',
      LOGNAME: 'tester',
      SHELL: '/bin/zsh',
      TMPDIR: '/var/folders/tmp/',
      SSH_AUTH_SOCK: '/tmp/ssh.sock',
      __CF_USER_TEXT_ENCODING: '0x1F5:0x19:0x34',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      PATH: '/opt/homebrew/bin:/usr/bin',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      ALL_PROXY: 'http://127.0.0.1:7897',
      NO_PROXY: 'localhost,127.0.0.1,::1',
      http_proxy: 'http://127.0.0.1:7897',
      https_proxy: 'http://127.0.0.1:7897',
      all_proxy: 'http://127.0.0.1:7897',
      no_proxy: 'localhost,127.0.0.1,::1',
      ANTIGRAVITY_AGENT: '1',
      ANTHROPIC_BASE_URL: 'https://llm-proxy.example.com',
      npm_lifecycle_event: 'package:install',
      INIT_CWD: '/Users/tester/repo',
    });

    expect(cleaned).toEqual({
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: '/Users/tester',
      USER: 'tester',
      LOGNAME: 'tester',
      SHELL: '/bin/zsh',
      TMPDIR: '/var/folders/tmp/',
      SSH_AUTH_SOCK: '/tmp/ssh.sock',
      __CF_USER_TEXT_ENCODING: '0x1F5:0x19:0x34',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
    });
  });

  it('passes bash syntax check and sanitizes environment before calling open in worker script', () => {
    execFileSync('/bin/bash', ['-n', WORKER_SCRIPT], { stdio: 'pipe' });
    const source = readFileSync(WORKER_SCRIPT, 'utf8');
    expect(source).toContain('/usr/bin/env -i "${env_args[@]}" /usr/bin/open "$@"');
  });
});
