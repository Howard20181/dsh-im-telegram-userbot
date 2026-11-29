/**
 * The loopback page that signs a new account in. QR first — scanning with a signed-in phone
 * needs no typing — with the phone form as the fallback for a device that cannot scan.
 *
 * DSH's card has no text input, so the browser does the input; the server behind this page lives
 * as long as this plugin and is bound to `127.0.0.1`.
 *
 * @module dsh-im-telegram-userbot/login-page
 */

/** The page. The server injects the per-server token. */
export const LOGIN_PAGE = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录新的 Telegram 账号</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 48px 20px; }
  main { max-width: 460px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p.hint { opacity: .72; margin: 0 0 20px; }
  .qr { display: flex; justify-content: center; padding: 16px; border-radius: 12px;
        background: #fff; }
  .qr img { width: 260px; height: 260px; image-rendering: pixelated; }
  .qr.empty { color: #111; font-size: 13px; padding: 60px 16px; }
  label { display: block; font-size: 13px; opacity: .72; margin: 16px 0 6px; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; font: inherit;
          border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
          border-radius: 8px; background: transparent; color: inherit; }
  button { margin-top: 18px; width: 100%; padding: 11px 16px; font: inherit; font-weight: 600;
           border: 0; border-radius: 8px; background: #2563eb; color: #fff; cursor: pointer; }
  button[disabled] { opacity: .5; cursor: default; }
  button.link { background: none; color: inherit; font-weight: 400; text-decoration: underline;
                opacity: .72; margin-top: 12px; }
  .status { margin-top: 18px; padding: 12px 14px; border-radius: 8px;
            background: color-mix(in srgb, currentColor 6%, transparent); }
  .error { color: #dc2626; }
  .ok { color: #16a34a; }
  .hidden { display: none; }
</style>
</head>
<body>
<main>
  <h1>登录新的 Telegram 账号</h1>
  <p class="hint">当前账号继续运行。扫码或填手机号登录的账号会存进 state/accounts/，之后可在 DSH 卡片上一键切换。</p>

  <section id="qrSection">
    <div id="qrBox" class="qr empty">正在获取二维码…</div>
    <button id="toPhone" class="link" type="button">改用手机号登录</button>
  </section>

  <section id="phoneSection" class="hidden">
    <div id="form"></div>
    <button id="toQr" class="link" type="button">改用扫码登录</button>
  </section>

  <div id="status" class="status">正在读取登录状态…</div>
</main>
<script>
const token = new URLSearchParams(location.search).get('token') || '';
const qrBox = document.getElementById('qrBox');
const form = document.getElementById('form');
const statusBox = document.getElementById('status');
const qrSection = document.getElementById('qrSection');
const phoneSection = document.getElementById('phoneSection');
let state = '';
let lastError = '';
let qrExpires = 0;

const api = async (path, body) => {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || ('HTTP ' + response.status));
  return data;
};

const field = (label, type, id) =>
  '<label for="' + id + '">' + label + '</label><input id="' + id + '" type="' + type + '" autocomplete="off">';

function showQr(next) {
  const fresh = next.qr && Date.now() < next.qr.expires;
  if (!fresh) {
    qrBox.className = 'qr empty';
    qrBox.textContent = next.qr ? '二维码已过期，正在换新…' : '正在获取二维码…';
    return;
  }
  if (qrExpires !== next.qr.expires) {
    qrExpires = next.qr.expires;
    qrBox.className = 'qr';
    qrBox.innerHTML = '<img alt="Telegram login QR code" src="/v1/login/qr.svg?token=' + encodeURIComponent(token) + '&t=' + next.qr.expires + '">';
  }
}

function render(next) {
  const changed = next.state !== state;
  state = next.state;
  if (state === 'password_required') {
    qrSection.classList.add('hidden');
    phoneSection.classList.remove('hidden');
    const attempts = String(next.attempts || 0);
    if (changed || form.dataset.state !== state || form.dataset.attempts !== attempts) {
      form.dataset.state = state;
      form.dataset.attempts = attempts;
      const tries = next.attempts > 0 ? '（第 ' + next.attempts + ' 次，共 ' + next.maxAttempts + ' 次）' : '';
      form.innerHTML = '<p class="hint">该账号启用了两步验证' + (next.hint ? '：' + next.hint : '') + tries + '</p>'
        + field('两步验证密码', 'password', 'password') + '<button id="go">登录</button>';
      document.getElementById('go').onclick = () => {
        const typed = document.getElementById('password').value;
        // Clear the field so a retry starts empty; the value is captured before clearing.
        document.getElementById('password').value = '';
        return run(() => api('/v1/login/password', { password: typed }));
      };
    }
  } else if (state === 'code_sent' || state === 'verifying') {
    qrSection.classList.add('hidden');
    phoneSection.classList.remove('hidden');
    if (changed || form.dataset.state !== state) {
      form.dataset.state = state;
      form.innerHTML = '<p class="hint">验证码已发到 ' + (next.phoneMasked || '该账号') + '</p>'
        + field('登录验证码', 'text', 'code') + '<button id="go">确认</button>';
      document.getElementById('go').onclick = () => run(() => api('/v1/login/code', { code: document.getElementById('code').value }));
    }
  } else if (state === 'authorized') {
    qrSection.classList.add('hidden');
    phoneSection.classList.add('hidden');
    statusBox.className = 'status ok';
    statusBox.textContent = '已登录并保存：' + (next.savedTo || '') + ' — 回到 DSH 卡片即可切换到它';
    return;
  } else {
    // qr, starting and idle: the QR stays the primary path.
    qrSection.classList.remove('hidden');
    phoneSection.classList.add('hidden');
    if (form.dataset.state !== undefined) {
      form.dataset.state = undefined;
      form.innerHTML = '';
    }
    showQr(next);
  }
  const message = next.error || '';
  statusBox.className = 'status' + (message ? ' error' : '');
  statusBox.textContent = message
    || (state === 'qr' ? '用手机 Telegram 扫一扫（设置 → 设备 → 扫码登录，或直接相机扫）'
      : state === 'code_sent' || state === 'verifying' ? '等待验证码'
      : state === 'password_required' ? '等待两步验证密码'
      : state === 'starting' ? '正在请求验证码…' : '未开始');
  lastError = message;
}

async function run(action) {
  const button = document.getElementById('go');
  if (button) button.disabled = true;
  try {
    render(await action());
  } catch (error) {
    statusBox.className = 'status error';
    statusBox.textContent = error.message;
  } finally {
    const again = document.getElementById('go');
    if (again) again.disabled = false;
  }
}

document.getElementById('toPhone').onclick = () => {
  qrSection.classList.add('hidden');
  phoneSection.classList.remove('hidden');
  form.dataset.state = '';
  form.innerHTML = field('手机号（国际格式）', 'tel', 'phone') + '<button id="go">发送验证码</button>';
  document.getElementById('go').onclick = () => run(() => api('/v1/login/start', { phone: document.getElementById('phone').value }));
};

document.getElementById('toQr').onclick = () => {
  phoneSection.classList.add('hidden');
  qrSection.classList.remove('hidden');
  run(() => api('/v1/login/qr', {}));
};

async function poll() {
  try {
    const next = await api('/v1/login');
    if (next.state !== state || next.error !== lastError || (next.qr && next.qr.expires !== qrExpires)) render(next);
  } catch (error) {
    // A closed server means the attempt ended; say so instead of showing the fetch failure.
    const ended = /Failed to fetch|NetworkError|load failed/i.test(error.message);
    statusBox.className = 'status error';
    statusBox.textContent = ended
      ? '登录会话已结束。回到 DSH 插件页的 Telegram 卡片重新点「登录新账号」。'
      : error.message;
    clearInterval(timer);
  }
}

poll();
setInterval(poll, 2000);
</script>
</body>
</html>
`
