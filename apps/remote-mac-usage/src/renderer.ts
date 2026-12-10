import { poolPercent, currentQuota, missingResetText, providerRows, quotaLabel, SERVICE_LABEL, visibleAccounts, type Account, type Command, type Device, type ProviderRow, type Quota, type Snapshot } from './model';
import { demoSnapshot } from './demo';

const root = document.getElementById('app')!;
let snapshot: Snapshot, latest: Snapshot, preview = false;
let pendingSelection: string[] | null = null, selectionRevision = 0;
let pendingOrder: string[] | null = null, orderRevision = 0, draggedDevice: string | null = null;
let pendingDisabled: string[] | null = null, providerRevision = 0;
function orderedDevices() {
  const rank = new Map(snapshot.deviceOrder.map((id, i) => [id, i]));
  return [...snapshot.devices].sort((a, b) => (rank.get(a.deviceId) ?? rank.size) - (rank.get(b.deviceId) ?? rank.size));
}
let fields: Record<string, string> = { org: 'xd', identifier: '', code: '' };
let codeSent = false, uiError = '';
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const button = (text: string, action: string, extra = '') => `<button type="button" data-action="${action}" ${extra}>${escape(text)}</button>`;
const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
function until(q: Quota | undefined, available: boolean) {
  if (!available) return '暂时不可用';
  if (!q) return '暂无额度数据';
  if (!currentQuota(q)) return '已到重置时间，等待刷新';
  if (!q.resetsAt) return missingResetText(q);
  const minutes = Math.max(1, Math.ceil((q.resetsAt * 1000 - Date.now()) / 60000));
  return minutes >= 1440 ? `${Math.floor(minutes / 1440)} 天 ${Math.floor(minutes % 1440 / 60)} 小时后重置` :
    minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分后重置` : `${minutes} 分钟后重置`;
}
function quota(q: Quota | undefined, label: string, available: boolean, precise = false) {
  const valid = available && currentQuota(q), remaining = valid ? q.remaining : 0;
  const value = precise ? poolPercent(remaining) : String(Math.round(remaining));
  return `<div class="quota ${valid && remaining <= 25 ? 'low' : ''}"><div class="label">${escape(label)} · 剩余</div>
    <div class="number">${valid ? escape(value) : '—'}${valid ? '<small>%</small>' : ''}</div>
    <progress max="100" value="${remaining}" aria-label="${escape(label)}剩余${valid ? escape(value) + '%' : '未知'}"></progress>
    <div class="reset">${escape(until(q, available))}</div>${precise && valid && q.resetsAt
      ? `<div class="reset">${escape(date(q.resetsAt * 1000))} 重置</div>` : ''}
    ${precise && valid ? `<div class="pool-used">已用 ${escape(poolPercent(100 - q.remaining))}%</div>` : ''}</div>`;
}
function identity(a: Account) {
  const email = a.identity?.trim();
  return email && !a.name.includes(email) ? `<p class="identity">${escape(email)}</p>` : '';
}
function account(a: Account, d: Device) {
  const available = d.online && d.remoteControlEnabled && !d.error && !a.failed;
  if (a.service === 'Antigravity') {
    const groups = new Map<string, Quota[]>();
    for (const q of a.windows) {
      if (!q.label) continue;
      const windows = groups.get(q.label) ?? [];
      windows.push(q);
      groups.set(q.label, windows);
    }
    return `<article class="account"><div class="account-heading"><div class="account-title"><h3>${escape(a.name || 'Agy')}</h3>${identity(a)}</div><span class="brand">${a.updatedAt
      ? `更新于 ${escape(date(a.updatedAt))}` : '等待有效读数'}</span></div>
      ${a.error ? `<p class="pool-error" role="status">${escape(a.error)}</p>` : ''}
      ${[...groups].map(([name, windows]) => `<section class="agy-quota-group"><h4>${escape(name === 'Gemini Models'
        ? 'Gemini 模型' : name === 'Claude and GPT models' ? 'Claude／GPT 模型' : name)}</h4>
      <div class="quotas">${windows.sort((left, right) => (left.minutes ?? 0) - (right.minutes ?? 0))
        .map(q => quota(q, q.minutes === 300 ? '5 小时' : '每周', !!available, true)).join('')}</div></section>`).join('')}</article>`;
  }
  const windows = a.windows.filter(q => !q.label).sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  const title = a.failed ? '暂未获取额度' : a.updatedAt ? `数据更新于 ${date(a.updatedAt)}` : d.checkedAt ? `读取于 ${date(d.checkedAt)} · 数据更新时间未知` : '等待首次读取';
  return `<article class="account"><div class="account-heading"><div class="account-title"><h3>${escape(a.name)}</h3>${identity(a)}</div><span class="brand">${escape(a.service)}${a.plan ? `<br>${escape(a.plan)}` : ''}</span></div>
    <div class="quotas">${windows.length ? windows.map(q => quota(q, quotaLabel(q), !!available)).join('') : quota(undefined, '订阅额度', !!available)}</div>
    <details data-key="${escape(d.deviceId + ':' + a.id)}"><summary>${escape(title)} · 详情</summary>
      ${a.windows.length ? a.windows.map(q => `<div class="detail-row"><span>${escape(quotaLabel(q))}</span><span>${available && currentQuota(q) ? `剩余 ${Math.round(q.remaining)}%` : '等待有效额度'}<br>${q.resetsAt ? escape(date(q.resetsAt * 1000) + ' 重置') : escape(missingResetText(q))}</span></div>`).join('') : '<p>远端暂未返回有效额度，请确认账号登录状态和 Cindy 版本。</p>'}
    </details></article>`;
}
function device(d: Device) {
  const status = !d.online ? '离线' : !d.remoteControlEnabled ? '未开放远程连接' : d.error ? '读取失败' : '在线';
  const accounts = visibleAccounts(d, snapshot.disabledProviders);
  const allOff = !accounts.length && !!d.providers?.length && d.providers.every(p => snapshot.disabledProviders?.includes(p.id));
  return `<section data-device-section="${escape(d.deviceId)}" class="device ${!d.online || !d.remoteControlEnabled ? 'offline' : ''}"><div class="device-title"><div class="device-name"><button type="button" class="drag-handle" draggable="true" data-drag-device="${escape(d.deviceId)}" aria-label="调整 ${escape(d.name)} 的排序" title="拖动排序，也可聚焦后按上下方向键">⠿</button><h2>${escape(d.name)}</h2></div><span class="status">${status}</span></div>
    ${d.error ? `<p class="empty">${escape(d.error)}</p>` : ''}
    ${accounts.map(a => account(a, d)).join('')}
    ${accounts.length ? '' : `<p class="empty">${!d.online ? '电脑上线后会自动读取额度。' : !d.remoteControlEnabled ? '请在这台电脑上开启 Cindy 远程连接。' : allOff ? '这台电脑上的供应商都已关闭，可在「供应商」里重新打开。' : snapshot.busy ? '正在读取订阅账号…' : d.error ? '可点击刷新重新读取。' : '未找到可读取的 Claude / ChatGPT / Agy 订阅账号。'}</p>`}</section>`;
}
function providerOption(row: ProviderRow, i: number) {
  const service = SERVICE_LABEL[row.service];
  const where = row.deviceNames.join('、');
  const sub = !row.deviceNames.length ? `${service} · 已关闭，不读取额度` : row.name === service ? where : `${service} · ${where}`;
  return `<label class="provider-option ${row.enabled ? '' : 'off'}" title="${row.locked ? '至少保留一个供应商' : ''}"><span class="provider-text"><span class="provider-name">${escape(row.name)}</span><span class="provider-sub">${escape(sub)}</span>${row.accounts.length ? `<span class="provider-accounts" aria-label="${escape(row.name)} 的账户">${row.accounts.map(label => `<span class="provider-account">${escape(label)}</span>`).join('')}</span>` : ''}</span>
    <input id="provider-option-${i}" type="checkbox" role="switch" data-provider-id="${escape(row.id)}" aria-label="显示 ${escape(row.name)}" ${row.enabled ? 'checked' : ''} ${row.locked ? 'disabled' : ''}></label>`;
}
function providerPicker() {
  const rows = providerRows(snapshot);
  if (!rows.length) return '';
  const on = rows.filter(row => row.enabled).length;
  return `<details class="picker provider-picker" data-key="provider-picker"><summary id="providers" aria-label="供应商开关，已打开 ${on} 个，共 ${rows.length} 个">供应商 ${on}/${rows.length}</summary>
    <div class="picker-options provider-options" role="group" aria-label="选择要显示的供应商">${rows.map(providerOption).join('')}
    <p class="provider-note">关闭后不再显示，也不再向远端读取它的额度；对所有电脑生效，至少保留一个。</p></div></details>`;
}
function input(name: string, label: string, placeholder = '', type = 'text') {
  return `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" required maxlength="254" placeholder="${placeholder}" value="${escape(fields[name])}" autocomplete="${name === 'code' ? 'one-time-code' : 'off'}" ${snapshot.busy ? 'disabled' : ''}>`;
}
function login() {
  const disabled = snapshot.busy ? 'disabled' : '';
  let body = '';
  if (snapshot.login.kind === 'browser') body = `<div class="browser-wait"><p>已打开浏览器，请在那里完成企业登录。</p><p class="muted">完成后会自动回到额度总览。</p>${button('取消登录', 'cancel')}</div>`;
  else if (snapshot.login.kind === 'connections' || snapshot.login.kind === 'accounts') {
    const kind = snapshot.login.kind === 'connections' ? 'connection' : 'account';
    body = `<div class="choices"><p>${kind === 'connection' ? '选择企业登录入口' : '选择账号'}</p>${snapshot.login.choices.map(c => button(c.name, kind, `data-id="${escape(c.id)}" ${disabled}`)).join('')}${button('返回', 'cancel')}</div>`;
  } else if (snapshot.login.kind === 'verification') body = `<form data-form="sso-verify"><p>验证码将发送到 ${escape(snapshot.login.target)}</p>${input('code', '验证码', '输入验证码')}
    <div class="row">${button('获取验证码', 'sso-send-code', disabled)}<button class="primary" ${disabled}>完成验证</button></div>${button('返回', 'cancel')}</form>`;
  else body = `<form data-form="sso">${input('org', '企业 SSO', '企业标识或域名')}<button class="primary" ${disabled}>${snapshot.busy ? '正在连接…' : '使用企业 SSO 登录'}</button></form>
    <details data-key="code-login"><summary>使用手机号或邮箱登录</summary><form data-form="code">${input('identifier', '手机号或邮箱', '输入手机号或邮箱')}${input('code', '验证码', '输入验证码')}
    <div class="row">${button(codeSent ? '重新获取' : '获取验证码', 'send-code', disabled)}<button class="primary" ${disabled}>登录</button></div>${codeSent ? '<p class="sent">验证码已发送，请查收。</p>' : ''}</form></details>
    <p class="note">登录与远端电脑相同的 Cindy 账号。登录状态加密保存在本机，订阅凭证留在远端电脑。</p>
    <div class="row note">${button('先看看界面', 'demo', disabled)}${snapshot.error ? button('清除本机登录', 'logout') : ''}</div>`;
  return `<section class="login"><img class="cat" src="icon.svg" alt="猫猫"><h1>额度，抬眼就看到。</h1><p class="subhead">把远端电脑的订阅额度，放进菜单栏。</p>${alert()}${body}<p class="note">猫猫 Mac · 中国大陆版</p></section>`;
}
function alert() { const error = uiError || snapshot.error; return error ? `<div class="alert" role="alert">${escape(error)}</div>` : ''; }
function dashboard() {
  const selected = snapshot.selectedDeviceIds;
  const filtered = orderedDevices().filter(d => !selected.length || selected.includes(d.deviceId));
  const selectionLabel = !selected.length ? '全部电脑' : selected.length === 1
    ? snapshot.devices.find(d => d.deviceId === selected[0])?.name ?? '已选 1 台电脑' : `已选 ${selected.length} 台电脑`;
  return `<div class="top"><div><h1>订阅额度</h1><p class="subhead">远端还有多少，一眼看清。</p></div><img class="cat" src="icon.svg" alt="猫猫"></div>
    ${snapshot.demo ? `<div class="demo">演示模式 · 以下数据均为虚构${preview ? ' ' + button('退出演示', 'leave-demo') : ''}</div>` : ''}${alert()}
    <div class="filters"><details class="picker device-picker" data-key="device-picker"><summary id="devices" aria-label="筛选电脑" title="${escape(selectionLabel)}">${escape(selectionLabel)}</summary>
      <div class="picker-options device-options" role="group" aria-label="选择要显示的电脑（可多选）"><label class="device-option"><input id="device-all" type="checkbox" data-device="all" ${!selected.length ? 'checked' : ''}><span>全部电脑</span></label>
      ${orderedDevices().map((d, i) => `<label class="device-option"><input id="device-option-${i}" type="checkbox" data-device-id="${escape(d.deviceId)}" ${selected.includes(d.deviceId) ? 'checked' : ''}><span>${escape(d.name)}</span></label>`).join('')}</div></details>${providerPicker()}${button(snapshot.busy ? '刷新中…' : '刷新', 'refresh', snapshot.busy ? 'disabled' : '')}</div>
    ${filtered.map(device).join('') || `<p class="empty">${snapshot.busy ? '正在查找你的电脑…' : '还没有可显示的电脑。在远端 Cindy 登录同一账号并开启远程连接后，它会出现在这里。'}</p>`}
    <footer class="footer"><div class="row"><span>${snapshot.updatedAt ? `最近检查 ${date(snapshot.updatedAt)}` : '等待刷新'}</span>${!snapshot.demo ? button('退出登录', 'logout') : ''}</div>
      <p>窗口打开时每 30 秒刷新。相同订阅在多台电脑共享额度，不能相加。</p><p>关闭窗口后，点击菜单栏猫猫即可再次打开。</p></footer>`;
}
function render(next: Snapshot) {
  const focus = document.activeElement as HTMLInputElement | null;
  const focusedId = focus?.id, focusedDevice = focus?.dataset.dragDevice, start = focus?.selectionStart, end = focus?.selectionEnd;
  root.querySelectorAll<HTMLInputElement>('input').forEach(el => fields[el.name] = el.value);
  const opened = new Set(Array.from(root.querySelectorAll<HTMLDetailsElement>('details[open]')).map(el => el.dataset.key));
  snapshot = next.signedIn && !next.demo ? { ...next,
    selectedDeviceIds: pendingSelection ?? next.selectedDeviceIds,
    deviceOrder: pendingOrder ?? next.deviceOrder,
    disabledProviders: pendingDisabled ?? next.disabledProviders ?? [],
  } : next;
  root.innerHTML = snapshot.signedIn ? dashboard() : login();
  root.setAttribute('aria-busy', String(snapshot.busy));
  root.querySelectorAll<HTMLDetailsElement>('details').forEach(el => { el.open = opened.has(el.dataset.key); });
  const input = (focusedId ? document.getElementById(focusedId) : focusedDevice
    ? Array.from(root.querySelectorAll<HTMLElement>('[data-drag-device]')).find(el => el.dataset.dragDevice === focusedDevice) : null) as HTMLInputElement | null;
  if (input && !input.hasAttribute('disabled')) { input.focus(); if (input.tagName === 'INPUT' && start !== null && start !== undefined) input.setSelectionRange(start, end ?? start); }
}
async function command(c: Command) {
  uiError = '';
  if (snapshot?.demo && !['hide', 'quit', 'state'].includes(c.kind)) return;
  try {
    const next = await window.cat.command(c);
    if (c.kind === 'send-code' && !next.error) codeSent = true;
    if (next.signedIn || c.kind === 'cancel' || c.kind === 'logout') { fields.code = ''; fields.identifier = ''; codeSent = false; }
    latest = next; if (!preview) render(next);
  } catch { uiError = '操作未完成，请重新打开猫猫后重试'; if (snapshot) render(snapshot); }
}
root.addEventListener('click', event => {
  const b = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!b || b.disabled) return;
  const action = b.dataset.action;
  if (action === 'demo') { preview = true; render(demoSnapshot()); return; }
  if (action === 'leave-demo') { preview = false; render(latest); return; }
  if (action === 'connection' || action === 'account') void command({ kind: action, id: b.dataset.id! });
  else if (action === 'send-code') void command({ kind: 'send-code', identifier: (document.getElementById('identifier') as HTMLInputElement).value });
  else void command({ kind: action } as Command);
});
root.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target as HTMLFormElement, data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? '').trim();
  if (form.dataset.form === 'sso') void command({ kind: 'sso', org: value('org') });
  if (form.dataset.form === 'code') void command({ kind: 'verify-code', identifier: value('identifier'), code: value('code') });
  if (form.dataset.form === 'sso-verify') void command({ kind: 'sso-verify', code: value('code') });
});
function setProviderEnabled(providerId: string, enabled: boolean) {
  const current = snapshot.disabledProviders ?? [];
  const disabledProviders = enabled ? current.filter(id => id !== providerId) : [...new Set([...current, providerId])];
  if (snapshot.demo) { render({ ...snapshot, disabledProviders }); return; }
  const revision = ++providerRevision;
  pendingDisabled = disabledProviders;
  render(snapshot);
  void command({ kind: 'set-provider-enabled', providerId, enabled }).finally(() => {
    if (revision === providerRevision) { pendingDisabled = null; render(latest); }
  });
}
root.addEventListener('change', event => {
  const target = event.target as HTMLInputElement;
  if (target.matches('.provider-option input')) { setProviderEnabled(target.dataset.providerId!, target.checked); return; }
  if (!target.matches('.device-option input')) return;
  const id = target.dataset.deviceId;
  const deviceIds = id === undefined ? [] : target.checked
    ? [...new Set([...snapshot.selectedDeviceIds, id])]
    : snapshot.selectedDeviceIds.filter(selected => selected !== id);
  if (snapshot.demo) { render({ ...snapshot, selectedDeviceIds: deviceIds }); return; }
  const revision = ++selectionRevision;
  pendingSelection = deviceIds;
  render(snapshot);
  void command({ kind: 'select-devices', deviceIds }).finally(() => {
    if (revision === selectionRevision) { pendingSelection = null; render(latest); }
  });
});
async function moveDevice(source: string, target: string) {
  const ids = orderedDevices().map(d => d.deviceId);
  const from = ids.indexOf(source), to = ids.indexOf(target);
  if (from < 0 || to < 0 || from === to) return;
  ids.splice(from, 1); ids.splice(to, 0, source);
  if (snapshot.demo) { render({ ...snapshot, deviceOrder: ids }); return; }
  const revision = ++orderRevision;
  pendingOrder = ids; render(snapshot);
  await command({ kind: 'reorder-devices', deviceIds: ids });
  if (revision === orderRevision) { pendingOrder = null; render(latest); }
}
function clearDrag() {
  draggedDevice = null;
  root.querySelectorAll('.drag-target').forEach(el => el.classList.remove('drag-target'));
}
root.addEventListener('dragstart', event => {
  const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-drag-device]');
  if (!handle || !event.dataTransfer) return;
  draggedDevice = handle.dataset.dragDevice!;
  event.dataTransfer.setData('text/plain', draggedDevice);
  event.dataTransfer.effectAllowed = 'move';
});
root.addEventListener('dragover', event => {
  const section = (event.target as HTMLElement).closest<HTMLElement>('[data-device-section]');
  if (!draggedDevice || !section) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  root.querySelectorAll('.drag-target').forEach(el => el.classList.remove('drag-target'));
  if (section.dataset.deviceSection !== draggedDevice) section.classList.add('drag-target');
});
root.addEventListener('drop', event => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-device-section]')?.dataset.deviceSection;
  if (!draggedDevice || !target) return;
  event.preventDefault();
  const source = draggedDevice; clearDrag(); void moveDevice(source, target);
});
root.addEventListener('dragend', clearDrag);
root.addEventListener('keydown', event => {
  const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-drag-device]');
  if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const visible = orderedDevices().filter(d => !snapshot.selectedDeviceIds.length || snapshot.selectedDeviceIds.includes(d.deviceId));
  const index = visible.findIndex(d => d.deviceId === handle.dataset.dragDevice);
  const target = visible[index + (event.key === 'ArrowUp' ? -1 : 1)];
  if (target) void moveDevice(handle.dataset.dragDevice!, target.deviceId).then(() => {
    Array.from(root.querySelectorAll<HTMLElement>('[data-drag-device]')).find(el => el.dataset.dragDevice === handle.dataset.dragDevice)?.focus();
  });
});
root.addEventListener('input', event => { if ((event.target as HTMLInputElement).name === 'identifier') codeSent = false; });
document.addEventListener('click', event => {
  const inside = (event.target as HTMLElement).closest('.picker');
  root.querySelectorAll<HTMLDetailsElement>('.picker[open]').forEach(picker => { if (picker !== inside) picker.open = false; });
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const picker = root.querySelector<HTMLDetailsElement>('.picker[open]');
  if (picker) { picker.open = false; picker.querySelector<HTMLElement>('summary')?.focus(); }
  else void command({ kind: 'hide' });
});
window.cat.subscribe(next => { latest = next; if (!preview) render(next); });
void command({ kind: 'state' });
