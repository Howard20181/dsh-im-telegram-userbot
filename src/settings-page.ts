/**
 * The settings page of one Telegram row.
 *
 * DSH's Plugins card shows state and buttons, not forms, so this page carries the fields an
 * operator sets: which chats and senders an admission rule admits, where their messages go, and the
 * few switches this row owns. Chats and senders are picked from Telegram's own directory, because a
 * platform id is not something a person can type.
 *
 * The document carries no build step: it is one string, served as-is, and talks to the routes in
 * `settings-route`. Its script avoids template literals so this file stays readable.
 *
 * @module dsh-im-telegram-userbot/settings-page
 */

/**
 * The paths the document calls.
 *
 * They are absolute because the page itself is served from a deeper path than the routes it posts
 * to: a relative `./state` would resolve beside the page, not under it.
 */
export interface SettingsPagePaths {
  /** Path answering the current configuration, and accepting a replacement. */
  state: string
  /** Path answering the pickers' searches. */
  search: string
}

/**
 * Render the settings document.
 *
 * @param paths - the routes this page calls.
 * @returns the page as one document.
 */
export function renderSettingsPage(paths: SettingsPagePaths): string {
  return SETTINGS_PAGE_TEMPLATE
    .replace('__STATE_BASE__', JSON.stringify(paths.state))
    .replace('__SEARCH_BASE__', JSON.stringify(paths.search))
}

/** The document, with its route base left as a placeholder for {@link renderSettingsPage}. */
const SETTINGS_PAGE_TEMPLATE = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Telegram 设置</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 14px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 28px 18px 80px; }
  main { max-width: 820px; margin: 0 auto; }
  h1 { font-size: 19px; margin: 0 0 4px; }
  .sub { opacity: .7; margin: 0 0 20px; font-size: 13px; }
  .card { border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 12px;
          padding: 16px 18px; margin: 0 0 14px; }
  .card h2 { font-size: 14px; margin: 0 0 12px; display: flex; align-items: center; gap: 10px; }
  .card h2 .grow { flex: 1; }
  label { display: block; font-size: 12px; opacity: .72; margin: 12px 0 5px; }
  input[type=text], input[type=password], input[type=number], select, textarea {
    width: 100%; padding: 8px 10px; font: inherit; color: inherit; background: transparent;
    border: 1px solid color-mix(in srgb, currentColor 24%, transparent); border-radius: 8px; }
  textarea { min-height: 62px; resize: vertical; }
  .row { display: flex; gap: 12px; flex-wrap: wrap; }
  .row > div { flex: 1 1 220px; }
  .check { display: flex; align-items: center; gap: 8px; margin: 12px 0 0; font-size: 13px; }
  .check input { width: 16px; height: 16px; }
  button { font: inherit; padding: 7px 13px; border-radius: 8px; cursor: pointer;
           border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
           background: color-mix(in srgb, currentColor 7%, transparent); color: inherit; }
  button:disabled { opacity: .45; cursor: default; }
  button.primary { background: #2f6feb; border-color: #2f6feb; color: #fff; }
  button.danger { color: #c0392b; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 0; }
  .chip { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 3px 8px;
          border-radius: 999px; background: color-mix(in srgb, currentColor 10%, transparent); }
  .chip b { font-weight: 600; }
  .chip span { opacity: .6; font-variant-numeric: tabular-nums; }
  .chip button { border: 0; background: none; padding: 0 2px; font-size: 13px; line-height: 1; opacity: .6; }
  .results { list-style: none; margin: 8px 0 0; padding: 0; max-height: 220px; overflow: auto;
             border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 8px; }
  .results li { padding: 7px 10px; cursor: pointer; display: flex; gap: 8px; align-items: baseline; }
  .results li + li { border-top: 1px solid color-mix(in srgb, currentColor 10%, transparent); }
  .results li:hover, .results li:focus { background: color-mix(in srgb, currentColor 8%, transparent); }
  .results li .kind { font-size: 11px; opacity: .6; min-width: 34px; }
  .results li .id { margin-left: auto; font-size: 11px; opacity: .55; font-variant-numeric: tabular-nums; }
  .hint { font-size: 12px; opacity: .6; margin: 6px 0 0; }
  .banner { border-radius: 10px; padding: 12px 14px; margin: 0 0 16px; font-size: 13px;
            background: color-mix(in srgb, #f0a020 16%, transparent);
            border: 1px solid color-mix(in srgb, #f0a020 42%, transparent); }
  .bar { position: fixed; left: 0; right: 0; bottom: 0; padding: 12px 18px;
         background: color-mix(in srgb, Canvas 92%, transparent); backdrop-filter: blur(8px);
         border-top: 1px solid color-mix(in srgb, currentColor 14%, transparent);
         display: flex; align-items: center; gap: 14px; }
  .bar .grow { flex: 1; font-size: 13px; opacity: .75; }
  .edited { opacity: 1; font-weight: 600; }
  .pick { margin-top: 4px; }
  .searchline { display: flex; gap: 8px; }
  .searchline input { flex: 1; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <h1>Telegram 设置</h1>
  <p class="sub">这里的每一项都会写进本行的配置并立即生效。聊天与发送者从 Telegram 直接选，不需要填 id。</p>
  <div class="banner" id="banner" hidden></div>
  <div id="form"></div>
  <div class="bar">
    <div class="grow" id="status">读取中…</div>
    <button id="reload">重新读取</button>
    <button class="primary" id="save" disabled>保存</button>
  </div>
</main>
<script>
'use strict';

var STATE_BASE = __STATE_BASE__;
var SEARCH_BASE = __SEARCH_BASE__;

var state = { loggedIn: false, account: null, config: null };
var draft = null;
var dirty = false;

function el(tag, props, children) {
  var node = document.createElement(tag);
  if (props) for (var key in props) {
    if (key === 'class') node.className = props[key];
    else if (key === 'text') node.textContent = props[key];
    else if (key === 'html') node.innerHTML = props[key];
    else node.setAttribute(key, props[key]);
  }
  if (children) for (var i = 0; i < children.length; i++) if (children[i]) node.appendChild(children[i]);
  return node;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function setStatus(text) { document.getElementById('status').textContent = text; }

function markDirty() {
  dirty = true;
  var node = document.getElementById('status');
  node.textContent = '有未保存的改动';
  node.className = 'grow edited';
  document.getElementById('save').disabled = !state.loggedIn;
}

function entryChip(entry, onRemove) {
  var chip = el('span', { class: 'chip' });
  chip.appendChild(el('b', { text: entry.title }));
  if (entry.group) chip.appendChild(el('em', { text: '群' , style: 'font-style:normal;opacity:.5;font-size:11px' }));
  chip.appendChild(el('span', { text: entry.id }));
  var remove = el('button', { type: 'button', title: '移除', text: '×' });
  remove.addEventListener('click', onRemove);
  chip.appendChild(remove);
  return chip;
}

function picker(options) {
  var wrap = el('div', { class: 'pick' });
  var chips = el('div', { class: 'chips' });
  var input = el('input', { type: 'text', placeholder: options.placeholder });
  var button = el('button', { type: 'button', text: '搜索' });
  var results = el('ul', { class: 'results', hidden: 'hidden' });
  var hint = el('p', { class: 'hint', text: options.hint });

  function renderChips() {
    chips.textContent = '';
    if (options.selected.length === 0) {
      chips.appendChild(el('span', { class: 'hint', text: '未选择 —— 留空表示不限制' }));
      return;
    }
    options.selected.forEach(function (entry, index) {
      chips.appendChild(entryChip(entry, function () {
        options.selected.splice(index, 1);
        renderChips();
        markDirty();
      }));
    });
  }

  function add(entry) {
    for (var i = 0; i < options.selected.length; i++) if (options.selected[i].id === entry.id) return;
    options.selected.push(entry);
    renderChips();
    markDirty();
  }

  function search() {
    results.textContent = '';
    results.hidden = false;
    results.appendChild(el('li', { text: '搜索中…' }));
    fetch(SEARCH_BASE + '?q=' + encodeURIComponent(input.value.trim()))
      .then(function (response) { return response.json(); })
      .then(function (body) {
        results.textContent = '';
        if (body.message) { results.appendChild(el('li', { text: body.message })); return; }
        var entries = body.entries || [];
        if (entries.length === 0) { results.appendChild(el('li', { text: '没有匹配结果' })); return; }
        entries.forEach(function (entry) {
          var item = el('li', { tabindex: '0' });
          item.appendChild(el('span', { class: 'kind', text: entry.group ? '群' : '人' }));
          item.appendChild(el('span', { text: entry.title }));
          item.appendChild(el('span', { class: 'id', text: entry.id }));
          item.addEventListener('click', function () { add(entry); results.hidden = true; });
          item.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') { add(entry); results.hidden = true; }
          });
          results.appendChild(item);
        });
      })
      .catch(function (error) { results.textContent = ''; results.appendChild(el('li', { text: String(error) })); });
  }

  button.addEventListener('click', search);
  input.addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); search(); } });

  wrap.appendChild(chips);
  var line = el('div', { class: 'searchline' });
  line.appendChild(input);
  line.appendChild(button);
  wrap.appendChild(line);
  wrap.appendChild(results);
  wrap.appendChild(hint);
  renderChips();
  return wrap;
}

function field(labelText, control) {
  var wrap = el('div', {});
  wrap.appendChild(el('label', { text: labelText }));
  wrap.appendChild(control);
  return wrap;
}

function textInput(value, placeholder, onInput) {
  var input = el('input', { type: 'text', placeholder: placeholder || '', value: value === undefined || value === null ? '' : String(value) });
  input.addEventListener('input', function () { onInput(input.value); markDirty(); });
  return input;
}

function selectInput(options, value, onChange) {
  var select = el('select', {});
  options.forEach(function (option) {
    var node = el('option', { value: option.value, text: option.label });
    if (option.value === value) node.setAttribute('selected', 'selected');
    select.appendChild(node);
  });
  select.addEventListener('change', function () { onChange(select.value); markDirty(); });
  return select;
}

function checkbox(labelText, value, onChange) {
  var wrap = el('label', { class: 'check' });
  var input = el('input', { type: 'checkbox' });
  if (value) input.setAttribute('checked', 'checked');
  input.addEventListener('change', function () { onChange(input.checked); markDirty(); });
  wrap.appendChild(input);
  wrap.appendChild(el('span', { text: labelText }));
  return wrap;
}

function sourceCard(source, index, sources) {
  var card = el('div', { class: 'card' });
  var head = el('h2', {});
  head.appendChild(el('span', { class: 'grow', text: '准入规则 ' + (index + 1) }));
  var remove = el('button', { type: 'button', class: 'danger', text: '删除' });
  remove.addEventListener('click', function () {
    sources.splice(index, 1);
    markDirty();
    render();
  });
  head.appendChild(remove);
  card.appendChild(head);

  card.appendChild(field('规则 id（决定会话存储与分派键，改它等于新建一条规则）',
    textInput(source.id, 'telegram-home', function (value) { source.id = value; })));

  card.appendChild(field('接收哪些聊天', picker({
    selected: source.chats,
    placeholder: '搜索群或频道名，留空可列出最近会话',
    hint: '留空表示这个账号的所有聊天都准入。',
  })));

  card.appendChild(field('接收哪些人', picker({
    selected: source.users,
    placeholder: '搜索联系人名字或用户名',
    hint: '留空表示不按发送者过滤。',
  })));

  var row = el('div', { class: 'row' });
  row.appendChild(field('存储范围', selectInput([
    { value: 'addressed', label: '只存 @ 到本账号的消息' },
    { value: 'all', label: '存全部消息（历史需要）' },
  ], source.store, function (value) { source.store = value; })));
  card.appendChild(row);

  card.appendChild(checkbox('允许会话往这些聊天发消息', source.writable === true, function (value) { source.writable = value; }));

  var dispatchOn = checkbox('把消息交给一个分派会话来回答', source.dispatch !== null, function (value) {
    if (value) {
      source.dispatch = {
        agentPreset: 'chat-reply', provider: '', model: '', cwd: '',
        delivery: 'steer', prompt: '', restrict: null,
      };
    } else {
      source.dispatch = null;
    }
    markDirty();
    render();
  });
  card.appendChild(dispatchOn);

  if (source.dispatch !== null) {
    var d = source.dispatch;
    var dRow = el('div', { class: 'row' });
    dRow.appendChild(field('agent 预设', textInput(d.agentPreset, 'chat-reply', function (v) { d.agentPreset = v; })));
    dRow.appendChild(field('模型提供方', textInput(d.provider, 'command-code', function (v) { d.provider = v; })));
    card.appendChild(dRow);
    var dRow2 = el('div', { class: 'row' });
    dRow2.appendChild(field('模型 id', textInput(d.model, 'deepseek/deepseek-v4.1-flash', function (v) { d.model = v; })));
    dRow2.appendChild(field('工作目录', textInput(d.cwd, 'C:/Users/me/.dsh/im', function (v) { d.cwd = v; })));
    card.appendChild(dRow2);
    var dRow3 = el('div', { class: 'row' });
    dRow3.appendChild(field('消息如何送达 agent', selectInput([
      { value: 'steer', label: 'steer（插进当前回合）' },
      { value: 'followup', label: 'followup（作为后续）' },
      { value: 'inject', label: 'inject（直接注入）' },
    ], d.delivery, function (v) { d.delivery = v; })));
    card.appendChild(dRow3);
    var promptArea = el('textarea', { placeholder: '给分派会话的额外说明' });
    promptArea.value = d.prompt || '';
    promptArea.addEventListener('input', function () { d.prompt = promptArea.value; markDirty(); });
    card.appendChild(field('分派提示词', promptArea));
  }

  return card;
}

function render() {
  var form = document.getElementById('form');
  form.textContent = '';
  var banner = document.getElementById('banner');

  if (!state.loggedIn) {
    banner.hidden = false;
    banner.textContent = '这个账号还没有登录。登录后才能读取联系人和搜索聊天 —— 请先在插件页本行的「配置」里完成扫码登录，再回到这一页。';
  } else {
    banner.hidden = true;
  }

  var general = el('div', { class: 'card' });
  general.appendChild(el('h2', { text: '通用' }));
  general.appendChild(field('富消息（标题、列表、表格）', selectInput([
    { value: 'auto', label: '自动（仅机器人账号启用）' },
    { value: 'on', label: '开启' },
    { value: 'off', label: '关闭' },
  ], draft.richMessages, function (v) { draft.richMessages = v; })));
  var genRow = el('div', { class: 'row' });
  genRow.appendChild(field('项目目录（日志默认落在这里）', textInput(draft.projectDir, '', function (v) { draft.projectDir = v; })));
  genRow.appendChild(field('日志文件', textInput(draft.logFile, '', function (v) { draft.logFile = v; })));
  general.appendChild(genRow);
  var apiRow = el('div', { class: 'row' });
  var apiIdInput = el('input', { type: 'number', placeholder: '从 my.telegram.org 取得', value: draft.apiId === null ? '' : String(draft.apiId) });
  apiIdInput.addEventListener('input', function () {
    var raw = apiIdInput.value.trim();
    draft.apiId = raw === '' ? null : Number(raw);
    markDirty();
  });
  apiRow.appendChild(field('api_id', apiIdInput));
  var apiHashInput = el('input', { type: 'password', placeholder: state.config.hasApiHash ? '已设置（留空则不修改）' : '未设置' });
  apiHashInput.addEventListener('input', function () {
    if (apiHashInput.value !== '') { draft.apiHash = apiHashInput.value; markDirty(); }
  });
  apiRow.appendChild(field('api_hash', apiHashInput));
  general.appendChild(apiRow);
  general.appendChild(checkbox('记录卡片与按钮的调试日志', draft.debug === true, function (v) { draft.debug = v; }));
  form.appendChild(general);

  if (!Array.isArray(draft.sources)) draft.sources = [];
  for (var i = 0; i < draft.sources.length; i++) form.appendChild(sourceCard(draft.sources[i], i, draft.sources));

  var add = el('button', { type: 'button', text: '新增一条准入规则' });
  add.addEventListener('click', function () {
    draft.sources.push({
      id: 'telegram-' + (draft.sources.length + 1),
      chats: [], users: [], writable: false, store: 'addressed', dispatch: null,
    });
    markDirty();
    render();
  });
  form.appendChild(add);

  var note = el('p', { class: 'hint', text: '没有准入规则时，这个账号的消息不会被存储，也不会被回答。' });
  form.appendChild(note);
}

function load() {
  setStatus('读取中…');
  fetch(STATE_BASE)
    .then(function (response) { return response.json(); })
    .then(function (body) {
      if (body.message && !body.config) { setStatus(body.message); return; }
      state = body;
      draft = clone(body.config);
      draft.apiHash = undefined;
      if (!Array.isArray(draft.sources)) draft.sources = [];
      document.getElementById('save').disabled = !state.loggedIn;
      dirty = false;
      render();
      setStatus(state.loggedIn ? ('已登录：' + (body.account || '')) : '未登录 —— 只能查看');
    })
    .catch(function (error) { setStatus('读取失败：' + String(error)); });
}

function save() {
  var payload = clone(draft);
  if (payload.apiHash === undefined) delete payload.apiHash;
  setStatus('保存中…');
  document.getElementById('save').disabled = true;
  fetch(STATE_BASE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: payload }),
  })
    .then(function (response) { return response.json(); })
    .then(function (body) {
      if (body.message) { setStatus('保存失败：' + body.message); document.getElementById('save').disabled = false; return; }
      dirty = false;
      document.getElementById('status').className = 'grow';
      // The Host answers before it writes, because writing rebuilds the row that serves this page.
      // Reloading is what shows whether the write was accepted.
      setStatus('已提交保存。本行会重建以应用配置；几秒后点「重新读取」确认。');
      document.getElementById('save').disabled = false;
    })
    .catch(function (error) { setStatus('保存失败：' + String(error)); document.getElementById('save').disabled = false; });
}

document.getElementById('save').addEventListener('click', save);
document.getElementById('reload').addEventListener('click', function () { if (!dirty || confirm('放弃未保存的改动？')) load(); });
load();
</script>
</body>
</html>
`;
