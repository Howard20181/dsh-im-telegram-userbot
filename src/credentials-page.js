/**
 * The page that collects `api_id` / `api_hash` for the Telegram adapter.
 *
 * It is served by the loopback server the card starts, so the values travel from the browser to
 * the Host process over loopback and land in the harness credential store. The page never renders
 * a stored value back: it shows whether one is configured, and lets the operator replace or clear
 * it.
 *
 * @module dsh-im-telegram-userbot/credentials-page
 */

/** Rendered by the credential server with `__TOKEN__` replaced by the session token. */
export const CREDENTIALS_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Telegram API 凭据</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 32px 16px; font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 520px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p.lead { margin: 0 0 24px; opacity: .75; }
  label { display: block; font-weight: 600; margin: 18px 0 6px; }
  input { width: 100%; box-sizing: border-box; padding: 10px 12px; font: inherit; border: 1px solid #8884; border-radius: 8px; background: transparent; color: inherit; }
  input:focus { outline: 2px solid #4a9eff; outline-offset: 1px; }
  .hint { font-size: 13px; opacity: .65; margin-top: 6px; }
  .row { display: flex; gap: 10px; margin-top: 24px; flex-wrap: wrap; }
  button { font: inherit; padding: 10px 18px; border-radius: 8px; border: 1px solid #8884; background: #4a9eff; color: #fff; cursor: pointer; font-weight: 600; }
  button.secondary { background: transparent; color: inherit; }
  button:disabled { opacity: .5; cursor: default; }
  .status { margin-top: 22px; padding: 12px 14px; border-radius: 8px; font-size: 14px; white-space: pre-wrap; }
  .status.ok { background: #2e7d3222; border: 1px solid #2e7d3255; }
  .status.bad { background: #c6282822; border: 1px solid #c6282855; }
  .status.idle { background: #8881; border: 1px solid #8883; }
  code { font-size: .92em; }
</style>
</head>
<body>
<main>
  <h1>Telegram API 凭据</h1>
  <p class="lead">这两项由 <a href="https://my.telegram.org" target="_blank" rel="noreferrer">my.telegram.org</a> →
  API development tools 提供，是<strong>应用标识</strong>，所有账号共用；它不等于账号密码，也不等于
  <code>session.txt</code> 里的登录授权。</p>

  <div id="current" class="status idle">正在读取当前状态…</div>

  <label for="apiId">api_id</label>
  <input id="apiId" inputmode="numeric" autocomplete="off" placeholder="例如 1234567">
  <div class="hint">5–10 位数字。</div>

  <label for="apiHash">api_hash</label>
  <input id="apiHash" autocomplete="off" spellcheck="false" placeholder="32 位十六进制">
  <div class="hint">32 个字符，小写十六进制。</div>

  <div class="row">
    <button id="save">保存到 DSH 凭据</button>
    <button id="migrate" class="secondary" hidden>从 state/telegram.env 迁移</button>
    <button id="clear" class="secondary">清除已保存的值</button>
  </div>

  <div id="message" class="status" hidden></div>
</main>
<script>
const token = '__TOKEN__';
const current = document.getElementById('current');
const message = document.getElementById('message');
const save = document.getElementById('save');
const clear = document.getElementById('clear');
const migrate = document.getElementById('migrate');

async function api(path, options) {
  const response = await fetch(path, Object.assign({ headers: { authorization: 'Bearer ' + token } }, options || {}));
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { message: text }; }
  if (!response.ok) throw new Error(body.message || ('HTTP ' + response.status));
  return body;
}

function show(kind, text) {
  message.hidden = false;
  message.className = 'status ' + kind;
  message.textContent = text;
}

function renderState(state) {
  current.hidden = false;
  if (state.configured) {
    current.className = 'status ok';
    current.textContent = '已配置（来源：' + state.source + '）。填入新值可以覆盖。';
  } else {
    current.className = 'status idle';
    current.textContent = '尚未配置。填入 api_id 与 api_hash 后保存，或在 profile 的环境变量里提供。';
  }
  clear.disabled = !state.writable;
  // Only an installation still reading the old dotenv has something to migrate.
  migrate.hidden = state.source !== 'dotenv';
}

async function refresh() {
  try {
    renderState(await api('/v1/credentials'));
  } catch (error) {
    current.className = 'status bad';
    current.textContent = '读取状态失败：' + error.message;
  }
}

save.onclick = async () => {
  save.disabled = true;
  try {
    const state = await api('/v1/credentials', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ apiId: document.getElementById('apiId').value, apiHash: document.getElementById('apiHash').value }),
    });
    document.getElementById('apiId').value = '';
    document.getElementById('apiHash').value = '';
    renderState(state);
    show('ok', '已保存。回到 DSH 的插件页点「检查」，连接会使用新的凭据。');
  } catch (error) {
    show('bad', error.message);
  } finally {
    save.disabled = false;
  }
};

clear.onclick = async () => {
  clear.disabled = true;
  try {
    renderState(await api('/v1/credentials/clear', { method: 'POST', headers: { authorization: 'Bearer ' + token } }));
    show('ok', '已清除。');
  } catch (error) {
    show('bad', error.message);
  } finally {
    clear.disabled = false;
  }
};

migrate.onclick = async () => {
  migrate.disabled = true;
  try {
    renderState(await api('/v1/credentials/migrate', { method: 'POST', headers: { authorization: 'Bearer ' + token } }));
    show('ok', '已从 state/telegram.env 迁移到 DSH 凭据。确认连接正常后可以删掉那个文件。');
  } catch (error) {
    show('bad', error.message);
  } finally {
    migrate.disabled = false;
  }
};

refresh();
</script>
</body>
</html>
`
