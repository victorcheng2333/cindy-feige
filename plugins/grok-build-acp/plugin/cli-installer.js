'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { createGunzip } = require('node:zlib');
const {
  compareVersions,
  detectCli,
  isUnifiedVersion,
  managedCliRoot,
  probeVersion,
  readChosenCli,
} = require('./resolve-cli.js');
const { writeJsonAtomic } = require('./account-dir.js');

const execFileAsync = promisify(execFile);
const PRIMARY_ORIGIN = 'https://x.ai';
const FALLBACK_ORIGIN = 'https://storage.googleapis.com';
const PRIMARY_BASE = `${PRIMARY_ORIGIN}/cli/unified`;
const FALLBACK_BASE = `${FALLBACK_ORIGIN}/grok-build-public-artifacts/cli/unified`;
const OFFICIAL_ORIGINS = [PRIMARY_ORIGIN, FALLBACK_ORIGIN];
const MAX_DOWNLOAD_BYTES = 700 * 1024 * 1024;
const MAX_BINARY_BYTES = 700 * 1024 * 1024;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const MANAGED_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function fail(code) {
  throw Object.assign(new Error(code), { maintenanceCode: code });
}

async function resolvePlatform(platform = process.platform, arch = process.arch) {
  const osName = { darwin: 'macos', linux: 'linux', win32: 'windows' }[platform];
  let archName = { x64: 'x86_64', arm64: 'aarch64' }[arch];
  if (!osName || !archName) fail('unsupported');
  if (osName === 'macos' && archName === 'x86_64') {
    try {
      const { stdout } = await execFileAsync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { timeout: 2000 });
      if (String(stdout).trim() === '1') archName = 'aarch64';
    } catch {}
  }
  const win = osName === 'windows';
  return { osName, archName, win, target: `${osName}-${archName}` };
}

async function fetchOfficial(url, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let current = url;
  for (let redirects = 0; redirects < 4; redirects++) {
    const target = new URL(current);
    if (target.protocol !== 'https:' || !OFFICIAL_ORIGINS.includes(target.origin) || target.username || target.password) {
      fail('source');
    }
    const response = await fetch(target, { redirect: 'manual', signal }).catch(() => fail('source'));
    if (response.ok && response.body) return response;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get('location')) {
      const error = Object.assign(new Error('source'), { maintenanceCode: 'source', httpStatus: response.status });
      throw error;
    }
    current = new URL(response.headers.get('location'), target).href;
  }
  fail('source');
}

async function fetchText(url, maxBytes = 64 * 1024, timeoutMs = 15_000) {
  const response = await fetchOfficial(url, timeoutMs);
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) fail('source');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function fetchLatestRelease() {
  const info = await resolvePlatform();
  let version;
  let bases;
  try {
    version = (await fetchText(`${PRIMARY_BASE}/latest`, 1024, 15_000)).replace(/\r/g, '').split('\n')[0].trim();
    bases = [PRIMARY_BASE, FALLBACK_BASE];
  } catch {
    version = (await fetchText(`${FALLBACK_BASE}/latest`, 1024, 15_000)).replace(/\r/g, '').split('\n')[0].trim();
    bases = [FALLBACK_BASE];
  }
  if (!VERSION_RE.test(version) || !isUnifiedVersion(version)) fail('source');
  const artifact = `agent-host-${version}-${info.target}${info.win ? '.exe' : ''}`;
  return { version, bases, artifact, win: info.win };
}

async function fetchExpectedSha256(release) {
  for (const base of release.bases) {
    try {
      const body = await fetchText(`${base}/${release.artifact}.sha256`, 4096, 15_000);
      const token = body.trim().split(/\s+/)[0];
      if (SHA256_RE.test(token)) return token.toLowerCase();
    } catch {}
  }
  return null;
}

async function openArtifactResponse(release) {
  for (const base of release.bases) {
    try {
      const gz = await fetchOfficial(`${base}/${release.artifact}.gz`, 420_000);
      return { response: gz, format: 'gz' };
    } catch (error) {
      if (error && error.httpStatus === 404) {
        try {
          const raw = await fetchOfficial(`${base}/${release.artifact}`, 420_000);
          return { response: raw, format: 'raw' };
        } catch {}
      }
    }
  }
  fail('source');
}

async function downloadToFile(response, destFile, onBytes) {
  const header = response.headers.get('content-length');
  const declared = header === null ? undefined : Number(header);
  if (declared > MAX_DOWNLOAD_BYTES) {
    await response.body.cancel();
    fail('package-too-large');
  }
  const encoding = response.headers.get('content-encoding');
  const identity = !encoding || encoding === 'identity';
  const total = identity && Number.isSafeInteger(declared) && declared > 0 ? declared : undefined;
  let received = 0;
  onBytes?.(0, total);
  await pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        received += chunk.byteLength;
        if (received > MAX_DOWNLOAD_BYTES) fail('package-too-large');
        if (total !== undefined && received > total) fail('integrity');
        onBytes?.(received, total);
        yield chunk;
      }
      if (!received || (total !== undefined && received !== total)) fail('integrity');
    },
    createWriteStream(destFile, { flags: 'wx', mode: 0o600 }),
  );
  return received;
}

async function gunzipAndHash(srcFile, destFile) {
  let written = 0;
  const hash = createHash('sha256');
  await pipeline(
    createReadStream(srcFile),
    createGunzip(),
    async function* (chunks) {
      for await (const chunk of chunks) {
        written += chunk.byteLength;
        if (written > MAX_BINARY_BYTES) fail('package-too-large');
        hash.update(chunk);
        yield chunk;
      }
      if (!written) fail('integrity');
    },
    createWriteStream(destFile, { flags: 'wx', mode: 0o600 }),
  );
  return hash.digest('hex');
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  }, async function (iterable) {
    for await (const _chunk of iterable) {}
  });
  return hash.digest('hex');
}

async function pruneOldInstalls(root, activeId) {
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === activeId || !MANAGED_ID_RE.test(entry.name)) continue;
      await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  } catch {}
}

function createReporter(emit) {
  let plan = [];
  let current = '';
  const queue = [];
  let timer;
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (queue.length) emit('cli-progress', { events: queue.splice(0) });
  };
  const push = (event) => {
    queue.push(event);
    if (queue.length >= 40) flush();
    else if (!timer) timer = setTimeout(flush, 200);
  };
  return {
    plan(steps) {
      plan = steps.slice();
    },
    step(name) {
      current = name;
      push({ step: current, index: plan.indexOf(current) + 1, count: plan.length });
      flush();
    },
    bytes(loaded, total) {
      push({ step: current, loaded, ...(total !== undefined ? { total } : {}) });
    },
    note(message) {
      push({ step: current, line: String(message || '').slice(0, 200) });
    },
    flush,
  };
}

let inflight = null;

async function cliMaintenance(params, notify) {
  const action = params && typeof params.action === 'string' ? params.action : 'check';
  if (action === 'check') {
    const detected = await detectCli();
    const release = await fetchLatestRelease();
    const currentVersion = detected.available ? detected.version : null;
    if (!currentVersion) {
      return { state: 'missing', version: null, latestVersion: release.version };
    }
    const cmp = compareVersions(currentVersion, release.version);
    return {
      state: cmp !== null && cmp < 0 ? 'newer' : 'current',
      version: currentVersion,
      latestVersion: release.version,
      source: detected.source,
    };
  }
  if (action !== 'install' && action !== 'update') {
    return { error: 'unsupported-action' };
  }
  if (inflight) return { error: 'busy' };
  if (readChosenCli()) return { error: 'custom-path' };

  const emit = typeof notify === 'function' ? notify : () => {};
  const reporter = createReporter(emit);
  const keepAlive = setInterval(() => emit('progress', { stage: 'cli-install' }), 10_000);

  inflight = (async () => {
    const release = await fetchLatestRelease();
    const expectedSha = await fetchExpectedSha256(release);
    if (!expectedSha) fail('integrity');

    const root = managedCliRoot();
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    const stage = await fs.mkdtemp(path.join(root, '.install-'));
    const id = randomUUID();
    const destination = path.join(root, id);
    const binName = release.win ? 'agent-host.exe' : 'agent-host';
    const executable = path.join(stage, binName);
    let activated = false;

    try {
      reporter.plan(['download', 'extract', 'verify', 'activate']);
      reporter.step('download');
      const { response, format } = await openArtifactResponse(release);
      const payload = path.join(stage, format === 'gz' ? 'payload.gz' : binName);
      await downloadToFile(response, payload, (loaded, total) => reporter.bytes(loaded, total));

      reporter.step('extract');
      let actualSha;
      if (format === 'gz') {
        actualSha = await gunzipAndHash(payload, executable);
        await fs.rm(payload, { force: true });
      } else {
        actualSha = await sha256File(executable);
      }

      reporter.step('verify');
      if (actualSha !== expectedSha) fail('integrity');
      if (!release.win) await fs.chmod(executable, 0o755);
      const probe = await probeVersion(executable, { timeoutMs: 15_000 });
      if (!probe.ok || compareVersions(probe.version, release.version) !== 0) {
        fail('verify');
      }
      reporter.note(`Verified Grok Build CLI ${probe.version}`);

      reporter.step('activate');
      await fs.rename(stage, destination);
      writeJsonAtomic(path.join(root, 'current.json'), { id, version: release.version });
      activated = true;
      await pruneOldInstalls(root, id);
      reporter.flush();
      return { state: 'installed', version: release.version, path: path.join(destination, binName) };
    } finally {
      clearInterval(keepAlive);
      reporter.flush();
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      if (!activated) await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    }
  })();

  try {
    return await inflight;
  } catch (error) {
    return {
      error: (error && error.maintenanceCode) || 'failed',
      message: String((error && error.message) || error).slice(0, 240),
    };
  } finally {
    clearInterval(keepAlive);
    inflight = null;
  }
}

module.exports = {
  FALLBACK_BASE,
  PRIMARY_BASE,
  cliMaintenance,
  fetchExpectedSha256,
  fetchLatestRelease,
  resolvePlatform,
};
