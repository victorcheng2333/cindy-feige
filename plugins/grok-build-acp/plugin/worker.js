'use strict';

const readline = require('node:readline');
const { accountLogin, accountLoginCancel, accountStatus } = require('./account-auth.js');
const { cliMaintenance } = require('./cli-installer.js');
const { listModels } = require('./models-probe.js');
const { chooseCli, clearChosenCli, detectCli } = require('./resolve-cli.js');
const { readUsage } = require('./usage-probe.js');

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function notify(method, params) {
  reply({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
}

function replyError(id, code, message, data) {
  reply({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } });
}

const handlers = {
  async detect(params) {
    const locale = params && typeof params.locale === 'string' ? params.locale : undefined;
    const cli = await detectCli({ locale });
    const status = cli.available ? await accountStatus({}).catch(() => null) : null;
    return Object.assign({}, cli, status ? { auth: status } : {});
  },
  cliMaintenance(params) {
    return cliMaintenance(params, notify);
  },
  setCliPath(params) {
    return chooseCli(params && params.path);
  },
  clearCliPath() {
    return clearChosenCli();
  },
  accountStatus(params) {
    return accountStatus(params || {});
  },
  accountLogin(params) {
    return accountLogin(params || {}, notify);
  },
  accountLoginCancel(params) {
    return accountLoginCancel(params || {});
  },
  listModels(params) {
    return listModels(params || {});
  },
  usage(params, request) {
    return readUsage(params || {}, request, notify);
  },
};

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

input.on('line', (line) => {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    replyError(null, -32700, 'Parse error');
    return;
  }
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    replyError(null, -32600, 'Invalid request');
    return;
  }
  const hasId = Object.prototype.hasOwnProperty.call(request, 'id') && request.id !== null;
  if (typeof request.method !== 'string') {
    if (hasId) replyError(request.id, -32600, 'Invalid request');
    return;
  }
  const handler = Object.prototype.hasOwnProperty.call(handlers, request.method) ? handlers[request.method] : null;
  if (!handler) {
    if (hasId) replyError(request.id, -32601, 'Method not found');
    return;
  }
  Promise.resolve()
    .then(() => handler(request.params, request))
    .then(
      (result) => {
        if (hasId) reply({ jsonrpc: '2.0', id: request.id, result });
      },
      (error) => {
        process.stderr.write(`[grok-build-acp worker] ${request.method} failed: ${error && error.message ? error.message : error}\n`);
        if (hasId) replyError(request.id, -32603, String((error && error.message) || error));
      },
    );
});
