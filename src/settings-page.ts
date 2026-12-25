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
  /** Path listing the agent presets, providers and provider models. */
  options: string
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
    .replace('__OPTIONS_BASE__', JSON.stringify(paths.options))
}

/** The document, with its route base left as a placeholder for {@link renderSettingsPage}. */
const SETTINGS_PAGE_TEMPLATE = `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Telegram 设置</title>
<style>
  :root {
    color-scheme: light dark;
    --fg: #1f2329;
    --muted: #646a73;
    --faint: #8a9099;
    --card: rgba(255, 255, 255, .78);
    --field: #ffffff;
    --line: rgba(31, 35, 41, .11);
    --line-strong: rgba(31, 35, 41, .2);
    --hover: rgba(31, 35, 41, .045);
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
    --accent-soft: rgba(37, 99, 235, .10);
    --accent-text: #ffffff;
    --danger: #c93b3b;
    --danger-soft: rgba(201, 59, 59, .08);
    --shadow: 0 1px 2px rgba(15, 23, 42, .04);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --fg: #e8eaed;
      --muted: #a2a8b3;
      --faint: #7f8794;
      --card: rgba(255, 255, 255, .045);
      --field: rgba(255, 255, 255, .055);
      --line: rgba(255, 255, 255, .10);
      --line-strong: rgba(255, 255, 255, .19);
      --hover: rgba(255, 255, 255, .065);
      --accent: #6b9bff;
      --accent-hover: #88afff;
      --accent-soft: rgba(107, 155, 255, .15);
      --accent-text: #0b1220;
      --danger: #ff9090;
      --danger-soft: rgba(255, 144, 144, .10);
      --shadow: none;
    }
  }
  * { box-sizing: border-box; }
  html { background: transparent; }
  html, body { margin: 0; }
  body {
    font: 13.5px/1.55 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
    color: var(--fg);
    background: transparent;
    padding: 24px 24px 96px;
    -webkit-font-smoothing: antialiased;
  }
  body.embedded { padding-top: 18px; }
  main { max-width: 900px; margin: 0 auto; }
  .page-head { margin: 0 2px 18px; }
  .page-head h1 { font-size: 20px; line-height: 1.3; font-weight: 650; margin: 0 0 4px; letter-spacing: -.01em; }
  .sub { color: var(--muted); font-size: 12.5px; margin: 0; }
  .section-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin: 4px 2px 12px; }
  .section-heading { flex: 1; min-width: 0; }
  .section-title { display: flex; align-items: center; gap: 8px; }
  .section-head h2 { font-size: 15px; line-height: 1.4; font-weight: 650; margin: 0; }
  .section-head p { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); }
  .card { border: 1px solid var(--line); border-radius: 14px; background: var(--card); box-shadow: var(--shadow); padding: 18px 20px 20px; margin: 0 0 14px; }
  .rule-card { padding-top: 16px; }
  .rule-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
  .rule-title { display: flex; align-items: center; gap: 9px; min-width: 0; }
  .rule-badge { display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 22px; padding: 0 7px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; flex: none; }
  .rule-head h3 { font-size: 14px; font-weight: 650; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rule-id-preview { font: 11.5px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; color: var(--faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .field { display: flex; flex-direction: column; gap: 6px; margin-top: 14px; min-width: 0; }
  label.field-label { font-size: 12.5px; font-weight: 550; color: var(--fg); display: block; }
  .hint { font-size: 11.5px; line-height: 1.5; color: var(--faint); margin: 0; }
  .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px 16px; margin-top: 14px; }
  .row .field { margin-top: 0; }
  input[type=text], input[type=password], input[type=number], select, textarea {
    width: 100%; color: inherit; font: inherit; background: var(--field);
    border: 1px solid var(--line-strong); border-radius: 9px; padding: 8px 11px; outline: none;
    transition: border-color .15s, box-shadow .15s, background .15s;
  }
  input[type=text], input[type=password], input[type=number], select { height: 36px; }
  select { padding-right: 28px; cursor: pointer; }
  textarea { min-height: 74px; resize: vertical; line-height: 1.55; }
  .mono { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 12.5px; }
  input::placeholder, textarea::placeholder { color: var(--faint); opacity: 1; }
  input:hover, select:hover, textarea:hover { border-color: color-mix(in srgb, var(--accent) 35%, var(--line-strong)); }
  input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
  button { font: inherit; font-size: 12.5px; font-weight: 550; color: var(--fg); background: var(--card); border: 1px solid var(--line-strong); border-radius: 9px; padding: 0 13px; height: 34px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer; white-space: nowrap; transition: background .15s, border-color .15s, color .15s, opacity .15s, transform .08s; }
  button:hover { background: var(--hover); }
  button:active { transform: translateY(1px); }
  button:focus-visible { outline: none; box-shadow: 0 0 0 3px var(--accent-soft); border-color: var(--accent); }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
  button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  button.add-rule { border-style: dashed; color: var(--accent); background: transparent; }
  button.add-rule:hover { background: var(--accent-soft); }
  button.danger { background: transparent; border-color: transparent; color: var(--danger); padding: 0 10px; }
  button.danger:hover { background: var(--danger-soft); }
  button:disabled { opacity: .45; cursor: default; transform: none; }
  .check { display: flex; align-items: flex-start; gap: 9px; margin-top: 12px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--field); cursor: pointer; font-size: 12.5px; line-height: 1.45; }
  .check:hover { border-color: var(--line-strong); }
  .check input[type=checkbox] { width: 16px; height: 16px; margin: 1px 0 0; accent-color: var(--accent); flex: none; cursor: pointer; }
  .check span { flex: 1; }
  .check b { font-weight: 600; }
  .check small { display: block; margin-top: 1px; font-size: 11.5px; color: var(--faint); }
  .subcard { margin-top: 12px; padding: 14px 14px 16px; border: 1px solid var(--line); border-radius: 11px; background: color-mix(in srgb, var(--field) 65%, transparent); }
  .subcard-title { font-size: 12.5px; font-weight: 650; margin: 0 0 2px; }
  .card-title { font-size: 14px; font-weight: 650; margin: 0 0 2px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; min-height: 28px; align-items: center; }
  .chips .empty { font-size: 11.5px; color: var(--faint); border: 1px dashed var(--line-strong); border-radius: 8px; padding: 4px 10px; }
  .chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; font-size: 12px; padding: 3px 4px 3px 9px; border-radius: 999px; background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent); color: var(--fg); }
  .chip b { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 260px; }
  .chip .chip-id { font: 11px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; color: var(--muted); white-space: nowrap; }
  .chip .chip-kind { font-size: 10.5px; font-weight: 600; color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); padding: 0 5px; border-radius: 4px; }
  .chip button { width: 20px; height: 20px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--muted); font-size: 14px; line-height: 1; }
  .chip button:hover { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--fg); }
  .searchline { display: flex; gap: 8px; }
  .searchline input { flex: 1; min-width: 0; }
  .results { list-style: none; margin: 8px 0 0; padding: 4px; max-height: 240px; overflow: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--field); box-shadow: var(--shadow); }
  .results li { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 6px 8px; border-radius: 7px; cursor: pointer; font-size: 12.5px; outline: none; }
  .results li:hover, .results li:focus { background: var(--hover); }
  .results li.placeholder { cursor: default; color: var(--faint); }
  .results li.placeholder:hover { background: transparent; }
  .results .kind { flex: none; font-size: 10.5px; font-weight: 600; color: var(--muted); background: var(--hover); padding: 1px 6px; border-radius: 5px; }
  .results .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .results .id { margin-left: auto; font: 11px/1.4 ui-monospace, "Cascadia Code", Consolas, monospace; color: var(--faint); white-space: nowrap; flex: none; }
  .empty-state { border: 1px dashed var(--line-strong); border-radius: 14px; padding: 24px 20px; text-align: center; color: var(--muted); font-size: 12.5px; margin-bottom: 14px; }
  .empty-state b { display: block; color: var(--fg); font-size: 13.5px; font-weight: 600; margin-bottom: 4px; }
  details.advanced { margin-top: 14px; border-top: 1px solid var(--line); padding-top: 14px; }
  details.advanced > summary { list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; font-weight: 600; color: var(--fg); user-select: none; }
  details.advanced > summary::-webkit-details-marker { display: none; }
  details.advanced > summary::after { content: '展开'; font-size: 11.5px; font-weight: 500; color: var(--accent); }
  details.advanced[open] > summary::after { content: '收起'; }
  .advanced-body { margin-top: 2px; }
  .banner { border-radius: 10px; padding: 11px 13px; margin: 0 0 16px; font-size: 12.5px; line-height: 1.55; background: color-mix(in srgb, #f0a020 13%, transparent); border: 1px solid color-mix(in srgb, #f0a020 38%, transparent); }
  .bar { position: fixed; left: 0; right: 0; bottom: 0; padding: 10px 24px; background: color-mix(in srgb, Canvas 91%, transparent); backdrop-filter: blur(12px); border-top: 1px solid var(--line); display: flex; align-items: center; gap: 10px; z-index: 10; }
  .bar .grow { flex: 1; min-width: 0; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar .grow.edited { color: var(--fg); font-weight: 550; }
  .bar .grow.error { color: var(--danger); }
  .bar button { height: 34px; }
  .count-pill { font-size: 11px; font-weight: 600; color: var(--muted); background: var(--hover); border-radius: 999px; padding: 1px 8px; font-variant-numeric: tabular-nums; }
  [hidden] { display: none !important; }
  @media (max-width: 560px) {
    body { padding: 16px 14px 92px; }
    .card { padding: 16px 14px; }
    .bar { padding: 10px 14px; }
    .section-head { flex-direction: column; gap: 8px; }
  }
</style>
</head>
<body>
<main>
  <div class="page-head" id="pageHead">
    <h1>Telegram 设置</h1>
    <p class="sub">这里的每一项都会写进本行的配置并立即生效。聊天与发送者从 Telegram 直接选，不需要填 id。</p>
  </div>
  <div class="banner" id="banner" hidden></div>
  <div id="form"></div>
  <div class="bar">
    <div class="grow" id="status">读取中…</div>
    <button id="reload" type="button">重新读取</button>
    <button class="primary" id="save" type="button" disabled>保存更改</button>
  </div>
</main>
<script>
'use strict';

var STATE_BASE = __STATE_BASE__;
var SEARCH_BASE = __SEARCH_BASE__;
var OPTIONS_BASE = __OPTIONS_BASE__;

var state = { loggedIn: false, account: null, config: null };
var draft = null;
var dirty = false;
var labelCache = {};
var searchSeq = 0;
var labelsWarm = false;
var selectionOptions = { loaded: false, presets: [], providers: [], models: {}, modelErrors: {}, modelPending: {}, pending: null, error: '' };

if (window.self !== window.top) {
  document.body.className = 'embedded';
  var pageHead = document.getElementById('pageHead');
  if (pageHead) pageHead.hidden = true;
}

function el(tag, props, children) {
  var node = document.createElement(tag);
  if (props) for (var key in props) {
    var value = props[key];
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  if (children) for (var i = 0; i < children.length; i++) if (children[i]) node.appendChild(children[i]);
  return node;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function setStatus(text, kind) {
  var node = document.getElementById('status');
  node.textContent = text;
  node.className = 'grow' + (kind ? ' ' + kind : '');
}

function updateSaveButton() {
  document.getElementById('save').disabled = !(state.loggedIn && dirty);
}

function markDirty() {
  dirty = true;
  var node = document.getElementById('status');
  node.textContent = '有未保存的改动';
  node.className = 'grow edited';
  updateSaveButton();
}

function entryLabel(entry) {
  return (entry && (entry.title || entry.id)) || '';
}

function rememberLabels(entries) {
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    if (entry && typeof entry.id === 'string') {
      labelCache[entry.id] = { id: entry.id, title: entry.title || entry.id, group: entry.group === true };
    }
  }
}

function hydrateList(list) {
  if (!Array.isArray(list)) return [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (typeof item === 'string') {
      var known = labelCache[item];
      out.push(known ? { id: item, title: known.title, group: known.group } : { id: item, title: item, group: false });
    } else if (item && typeof item === 'object' && typeof item.id === 'string') {
      var cached = labelCache[item.id];
      var title = item.title && item.title !== item.id ? item.title : cached ? cached.title : item.title || item.id;
      out.push({ id: item.id, title: title, group: item.group === true || (cached !== undefined && cached.group === true) });
    }
  }
  return out;
}

function normalizeConfig(config) {
  if (!Array.isArray(config.sources)) config.sources = [];
  for (var i = 0; i < config.sources.length; i++) {
    var source = config.sources[i];
    source.chats = hydrateList(source.chats);
    source.users = hydrateList(source.users);
    if (source.store !== 'all' && source.store !== 'addressed') source.store = 'addressed';
    if (source.writable === undefined) source.writable = false;
    if (!source.dispatch || typeof source.dispatch !== 'object') delete source.dispatch;
    else {
      var d = source.dispatch;
      if (!d.agentPreset) d.agentPreset = 'chat-reply';
      if (!d.provider) d.provider = '';
      if (!d.model) d.model = '';
      if (!d.cwd) d.cwd = '';
      if (d.delivery !== 'steer' && d.delivery !== 'followup' && d.delivery !== 'inject') d.delivery = 'steer';
      if (d.prompt === undefined) d.prompt = '';
    }
  }
}

function plainIds(list) {
  var out = [];
  if (!Array.isArray(list)) return out;
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    var id = typeof item === 'string' ? item : item && typeof item.id === 'string' ? item.id : '';
    if (id !== '') out.push(id);
  }
  return out;
}

function payloadFromDraft() {
  var payload = clone(draft);
  if (payload.apiHash === undefined) delete payload.apiHash;
  if (payload.apiId === null || payload.apiId === undefined) delete payload.apiId;
  var sources = [];
  var list = Array.isArray(payload.sources) ? payload.sources : [];
  for (var i = 0; i < list.length; i++) {
    var source = list[i];
    var out = {};
    for (var key in source) if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
    out.chats = plainIds(source.chats);
    out.users = plainIds(source.users);
    if (!out.dispatch || typeof out.dispatch !== 'object') delete out.dispatch;
    sources.push(out);
  }
  payload.sources = sources;
  return payload;
}

function entryChip(entry, onRemove) {
  var chip = el('span', { class: 'chip' });
  var title = entry.title || entry.id || '';
  if (title === entry.id) {
    chip.appendChild(el('span', { class: 'chip-id', text: entry.id || '' }));
  } else {
    chip.appendChild(el('b', { text: title }));
    if (entry.group) chip.appendChild(el('span', { class: 'chip-kind', text: '群' }));
    chip.appendChild(el('span', { class: 'chip-id', text: entry.id || '' }));
  }
  var remove = el('button', { type: 'button', title: '移除 ' + (title || '此项'), 'aria-label': '移除 ' + (title || '此项'), text: '×' });
  remove.addEventListener('click', onRemove);
  chip.appendChild(remove);
  return chip;
}

function picker(options) {
  var wrap = el('div', { class: 'pick' });
  var chips = el('div', { class: 'chips' });
  var input = el('input', { type: 'text', placeholder: options.placeholder, 'aria-label': options.label });
  var button = el('button', { type: 'button', text: '搜索' });
  var results = el('ul', { class: 'results', hidden: true });
  var hint = el('p', { class: 'hint', text: options.hint });
  var debounce = null;

  function selectedEntry(entry) {
    if (typeof entry === 'string') return { id: entry, title: entry, group: false };
    return entry;
  }

  function renderChips() {
    chips.textContent = '';
    if (options.selected.length === 0) {
      chips.appendChild(el('span', { class: 'empty', text: options.emptyLabel || '未选择 · 留空表示不限制' }));
      return;
    }
    options.selected.forEach(function (raw, index) {
      var entry = selectedEntry(raw);
      chips.appendChild(entryChip(entry, function () {
        options.selected.splice(index, 1);
        renderChips();
        markDirty();
      }));
    });
  }

  function add(entry) {
    var id = entry && entry.id;
    if (typeof id !== 'string' || id === '') return;
    for (var i = 0; i < options.selected.length; i++) {
      var existing = selectedEntry(options.selected[i]);
      if (existing.id === id) return;
    }
    options.selected.push({ id: id, title: entry.title || id, group: entry.group === true });
    labelCache[id] = { id: id, title: entry.title || id, group: entry.group === true };
    renderChips();
    markDirty();
  }

  function showPlaceholder(text) {
    results.textContent = '';
    results.hidden = false;
    results.appendChild(el('li', { class: 'placeholder', text: text }));
  }

  function search() {
    var query = input.value.trim();
    var seq = ++searchSeq;
    showPlaceholder(query === '' ? '正在读取最近会话与通讯录…' : '搜索中…');
    fetch(SEARCH_BASE + '?q=' + encodeURIComponent(query))
      .then(function (response) { return response.json(); })
      .then(function (body) {
        if (seq !== searchSeq) return;
        if (body.message) { showPlaceholder(body.message); return; }
        var entries = (Array.isArray(body.entries) ? body.entries : []).filter(function (entry) {
          return options.kind === 'users' ? entry.group !== true : entry.group === true;
        });
        rememberLabels(entries);
        if (entries.length === 0) { showPlaceholder('没有匹配结果，试试名字、用户名或其他关键词'); return; }
        results.textContent = '';
        entries.forEach(function (entry) {
          var item = el('li', { tabindex: '0' });
          item.appendChild(el('span', { class: 'kind', text: entry.group ? '群' : '人' }));
          item.appendChild(el('span', { class: 'name', text: entry.title || entry.id }));
          item.appendChild(el('span', { class: 'id', text: entry.id }));
          function choose() {
            add(entry);
            input.value = '';
            results.hidden = true;
          }
          item.addEventListener('click', choose);
          item.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') { event.preventDefault(); choose(); }
          });
          results.appendChild(item);
        });
      })
      .catch(function (error) { if (seq === searchSeq) showPlaceholder(String(error)); });
  }

  button.addEventListener('click', search);
  input.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') { event.preventDefault(); clearTimeout(debounce); search(); }
    if (event.key === 'Escape') results.hidden = true;
  });
  input.addEventListener('input', function () {
    clearTimeout(debounce);
    var query = input.value.trim();
    if (query === '') { searchSeq++; results.hidden = true; return; }
    debounce = setTimeout(function () { if (input.value.trim() === query) search(); }, 320);
  });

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

function field(labelText, control, hintText) {
  var wrap = el('div', { class: 'field' });
  wrap.appendChild(el('label', { class: 'field-label', text: labelText }));
  wrap.appendChild(control);
  if (hintText) wrap.appendChild(el('p', { class: 'hint', text: hintText }));
  return wrap;
}

function textInput(value, placeholder, onInput, className) {
  var input = el('input', { type: 'text', class: className || '', placeholder: placeholder || '', value: value === undefined || value === null ? '' : String(value) });
  input.addEventListener('input', function () { onInput(input.value); markDirty(); });
  return input;
}

function populateSelect(select, options, value) {
  select.textContent = '';
  var found = false;
  options.forEach(function (option) {
    if (option.value === value) found = true;
    var label = option.label || option.value || '';
    if (option.disabled) label += ' · 当前不可用';
    select.appendChild(el('option', { value: option.value, text: label, disabled: option.disabled === true }));
  });
  if (found) select.value = value;
  else if (options.length > 0) select.value = options[0].value;
  else select.value = '';
}

function selectInput(options, value, onChange) {
  var select = el('select', {});
  populateSelect(select, options, value);
  select.addEventListener('change', function () { onChange(select.value); markDirty(); });
  return select;
}

function withCurrentOption(options, value, suffix) {
  var list = Array.isArray(options) ? options.slice() : [];
  var current = value === undefined || value === null ? '' : String(value);
  if (current === '') return list;
  for (var i = 0; i < list.length; i++) if (list[i].value === current) return list;
  list.unshift({ value: current, label: current + (suffix || '（当前值，不在可选列表）') });
  return list;
}

function ensureOptions() {
  if (selectionOptions.loaded) return Promise.resolve();
  if (selectionOptions.pending) return selectionOptions.pending;
  selectionOptions.pending = fetch(OPTIONS_BASE)
    .then(function (response) { return response.json(); })
    .then(function (body) {
      if (body.message) { selectionOptions.error = body.message; return; }
      selectionOptions.presets = Array.isArray(body.presets) ? body.presets : [];
      selectionOptions.providers = Array.isArray(body.providers) ? body.providers : [];
      selectionOptions.error = '';
      selectionOptions.loaded = true;
    })
    .catch(function (error) { selectionOptions.error = String(error); })
    .then(function () { selectionOptions.pending = null; });
  return selectionOptions.pending;
}

function ensureModels(provider) {
  if (!provider) return Promise.resolve();
  if (Object.prototype.hasOwnProperty.call(selectionOptions.models, provider)) return Promise.resolve();
  if (selectionOptions.modelPending[provider]) return selectionOptions.modelPending[provider];
  selectionOptions.modelPending[provider] = fetch(OPTIONS_BASE + '?provider=' + encodeURIComponent(provider))
    .then(function (response) { return response.json(); })
    .then(function (body) {
      selectionOptions.models[provider] = Array.isArray(body.models) ? body.models : [];
      selectionOptions.modelErrors[provider] = body.message || '';
    })
    .catch(function (error) {
      selectionOptions.models[provider] = [];
      selectionOptions.modelErrors[provider] = String(error);
    })
    .then(function () { delete selectionOptions.modelPending[provider]; });
  return selectionOptions.modelPending[provider];
}

function checkbox(labelHtml, value, onChange) {
  var wrap = el('label', { class: 'check' });
  var input = el('input', { type: 'checkbox' });
  if (value) input.checked = true;
  input.addEventListener('change', function () { onChange(input.checked); markDirty(); });
  wrap.appendChild(input);
  wrap.appendChild(el('span', { html: labelHtml }));
  return wrap;
}

function sourceCard(source, index, sources) {
  var card = el('div', { class: 'card rule-card' });
  var head = el('div', { class: 'rule-head' });
  var title = el('div', { class: 'rule-title' });
  title.appendChild(el('span', { class: 'rule-badge', text: '规则 ' + (index + 1) }));
  title.appendChild(el('h3', { text: source.id || '未命名规则' }));
  var idPreview = el('span', { class: 'rule-id-preview', text: source.id || '' });
  head.appendChild(title);
  var remove = el('button', { type: 'button', class: 'danger', text: '删除规则' });
  remove.addEventListener('click', function () {
    if (sources.length > 0 && !confirm('删除规则「' + (source.id || ('规则 ' + (index + 1))) + '」？删除后需要点击保存才会生效。')) return;
    sources.splice(index, 1);
    markDirty();
    render();
  });
  head.appendChild(remove);
  card.appendChild(head);

  var idInput = textInput(source.id, 'telegram-home', function (value) {
    source.id = value;
    title.querySelector('h3').textContent = value || '未命名规则';
    idPreview.textContent = value;
  });
  card.appendChild(field('规则 ID', idInput, '决定会话存储与分派键；修改后会被视为一条新规则。'));

  card.appendChild(field('接收哪些聊天', picker({
    kind: 'chats',
    label: '搜索聊天',
    selected: source.chats,
    placeholder: '按群名或频道名搜索；留空点搜索可列出最近会话',
    hint: '不选表示这个账号的所有聊天都准入。',
    emptyLabel: '未选择 · 当前准入这个账号的所有聊天',
  })));

  card.appendChild(field('接收哪些人', picker({
    kind: 'users',
    label: '搜索发送者',
    selected: source.users,
    placeholder: '按联系人名字或用户名搜索',
    hint: '不选表示不按发送者过滤。',
    emptyLabel: '未选择 · 不限制发送者',
  })));

  var row = el('div', { class: 'row' });
  row.appendChild(field('存储范围', selectInput([
    { value: 'addressed', label: '只存 @ 到本账号的消息' },
    { value: 'all', label: '存全部消息（历史需要）' },
  ], source.store, function (value) { source.store = value; })));
  card.appendChild(row);

  card.appendChild(checkbox('<b>允许会话往这些聊天发消息</b><small>关闭时仍会接收和存储，但不会发出任何回复。</small>', source.writable === true, function (value) { source.writable = value; }));

  var hasDispatch = source.dispatch !== undefined && source.dispatch !== null;
  card.appendChild(checkbox('<b>交给分派会话自动回复</b><small>关闭时消息只入库，不会交给 agent 回答。</small>', hasDispatch, function (value) {
    if (value) {
      var defaultPreset = 'chat-reply';
      var presetFound = false;
      for (var p = 0; p < selectionOptions.presets.length; p++) {
        if (selectionOptions.presets[p].value === 'chat-reply') { presetFound = true; break; }
      }
      if (!presetFound) {
        for (var q = 0; q < selectionOptions.presets.length; q++) {
          if (!selectionOptions.presets[q].disabled) { defaultPreset = selectionOptions.presets[q].value; break; }
        }
      }
      var defaultProvider = selectionOptions.providers.length > 0 ? selectionOptions.providers[0].value : '';
      source.dispatch = { agentPreset: defaultPreset, provider: defaultProvider, model: '', cwd: '', delivery: 'steer', prompt: '' };
    } else {
      source.dispatch = null;
    }
    render();
  }));

  if (hasDispatch) {
    var d = source.dispatch;
    var box = el('div', { class: 'subcard' });
    box.appendChild(el('p', { class: 'subcard-title', text: '自动回复的会话配置' }));
    box.appendChild(el('p', { class: 'hint', text: '这些字段决定用哪个 agent 预设、模型和目录来回答消息。' }));
    var modelSelect = el('select', {});
    function fillModelSelect() {
      var provider = d.provider || '';
      var loaded = Object.prototype.hasOwnProperty.call(selectionOptions.models, provider);
      var models = loaded ? selectionOptions.models[provider] : [];
      var list = [];
      if (!provider) {
        list = [{ value: '', label: '请先选择模型提供方' }];
      } else if (!loaded) {
        list = [{ value: d.model || '', label: (d.model || '正在读取模型列表…') + (d.model ? '（正在读取…）' : '') }];
      } else if (models.length === 0) {
        if (d.model) {
          var failed = selectionOptions.modelErrors[provider];
          list = [{ value: d.model, label: d.model + (failed ? '（当前值；未能读取模型列表）' : '（当前值；该提供方没有公布模型）') }];
        } else {
          list = [{ value: '', label: selectionOptions.modelErrors[provider] ? '未能读取模型列表' : '该提供方没有可选的模型' }];
        }
      } else {
        list = withCurrentOption(models, d.model, '（当前值，不在可选列表）');
      }
      populateSelect(modelSelect, list, d.model || '');
    }
    fillModelSelect();
    modelSelect.addEventListener('change', function () {
      d.model = modelSelect.value;
      markDirty();
    });
    ensureModels(d.provider).then(function () {
      var models = Object.prototype.hasOwnProperty.call(selectionOptions.models, d.provider) ? selectionOptions.models[d.provider] : [];
      if (!d.model && models.length > 0) {
        d.model = models[0].value;
        markDirty();
      }
      fillModelSelect();
    });
    var dRow = el('div', { class: 'row' });
    dRow.appendChild(field('Agent 预设（agentPreset）', selectInput(
      withCurrentOption(selectionOptions.presets, d.agentPreset, '（当前值，不在预设列表）'),
      d.agentPreset,
      function (v) { d.agentPreset = v; },
    ), '来自 DSH 当前已注册的 agent 预设；读取失败时保留当前值。'));
    dRow.appendChild(field('模型提供方（provider）', selectInput(
      withCurrentOption(selectionOptions.providers, d.provider, '（当前值，不在提供方列表）'),
      d.provider,
      function (v) {
        d.provider = v;
        ensureModels(v).then(function () {
          var models = Object.prototype.hasOwnProperty.call(selectionOptions.models, v) ? selectionOptions.models[v] : [];
          var offered = false;
          for (var m = 0; m < models.length; m++) if (models[m].value === d.model) { offered = true; break; }
          if (models.length > 0 && !offered) {
            d.model = models[0].value;
            markDirty();
          }
          fillModelSelect();
        });
      },
    ), '来自 DSH 当前已注册的模型提供方；切换后会刷新模型列表。'));
    box.appendChild(dRow);
    var dRow2 = el('div', { class: 'row' });
    dRow2.appendChild(field('模型 ID（model）', modelSelect, '来自所选提供方公布的模型目录；读取失败时保留当前值。'));
    dRow2.appendChild(field('工作目录（cwd）', textInput(d.cwd, 'C:/Users/me/.dsh/im', function (v) { d.cwd = v; }), '必须是已存在的绝对路径。'));
    box.appendChild(dRow2);
    var dRow3 = el('div', { class: 'row' });
    dRow3.appendChild(field('消息如何送达 agent', selectInput([
      { value: 'steer', label: 'steer · 插入当前回合' },
      { value: 'followup', label: 'followup · 作为后续消息' },
      { value: 'inject', label: 'inject · 直接注入' },
    ], d.delivery, function (v) { d.delivery = v; })));
    box.appendChild(dRow3);
    var promptArea = el('textarea', { placeholder: '可选：给分派会话的额外说明' });
    promptArea.value = d.prompt || '';
    promptArea.addEventListener('input', function () { d.prompt = promptArea.value; markDirty(); });
    box.appendChild(field('分派提示词', promptArea));
    card.appendChild(box);
  }

  return card;
}

function render() {
  var form = document.getElementById('form');
  form.textContent = '';
  var banner = document.getElementById('banner');

  if (!state.loggedIn) {
    banner.hidden = false;
    banner.textContent = '这个账号还没有登录。登录后才能读取联系人和搜索聊天——请先在插件页本行的「配置」里完成扫码登录，再回到这一页。';
  } else {
    banner.hidden = true;
  }

  if (!Array.isArray(draft.sources)) draft.sources = [];

  var rulesHead = el('div', { class: 'section-head' });
  var rulesHeading = el('div', { class: 'section-heading' });
  var rulesTitle = el('div', { class: 'section-title' });
  rulesTitle.appendChild(el('h2', { text: '准入规则' }));
  rulesTitle.appendChild(el('span', { class: 'count-pill', text: String(draft.sources.length) }));
  rulesHeading.appendChild(rulesTitle);
  rulesHeading.appendChild(el('p', { text: '决定哪些聊天、哪些人的消息会被接收，以及要不要自动回复。' }));
  rulesHead.appendChild(rulesHeading);
  var add = el('button', { type: 'button', class: 'add-rule', text: '+ 新增规则' });
  add.addEventListener('click', function () {
    draft.sources.push({ id: 'telegram-' + (draft.sources.length + 1), chats: [], users: [], writable: false, store: 'addressed' });
    markDirty();
    render();
  });
  rulesHead.appendChild(add);
  form.appendChild(rulesHead);

  if (draft.sources.length === 0) {
    var empty = el('div', { class: 'empty-state' });
    empty.appendChild(el('b', { text: '还没有准入规则' }));
    empty.appendChild(el('span', { text: '添加规则并选择聊天后，这个账号才会接收消息；不配置时消息不会入库，也不会被回答。' }));
    form.appendChild(empty);
  } else {
    for (var i = 0; i < draft.sources.length; i++) form.appendChild(sourceCard(draft.sources[i], i, draft.sources));
  }

  var general = el('div', { class: 'card' });
  general.appendChild(el('h2', { class: 'card-title', text: '通用设置' }));
  general.appendChild(field('富消息（标题、列表、表格）', selectInput([
    { value: 'auto', label: '自动 · 仅机器人账号启用' },
    { value: 'on', label: '开启' },
    { value: 'off', label: '关闭' },
  ], draft.richMessages, function (v) { draft.richMessages = v; }), '用户账号如果要发送富消息，请选择「开启」。'));

  var advanced = el('details', { class: 'advanced' });
  advanced.appendChild(el('summary', { text: '路径、API 凭据与调试' }));
  var advancedBody = el('div', { class: 'advanced-body' });
  advancedBody.appendChild(field('项目目录', textInput(draft.projectDir, '', function (v) { draft.projectDir = v; }, 'mono'), '日志默认落在这个目录的 logs/ 下。'));
  advancedBody.appendChild(field('日志文件', textInput(draft.logFile, '', function (v) { draft.logFile = v; }, 'mono'), '每一条连接和操作记录都会追加到这里。'));
  var apiRow = el('div', { class: 'row' });
  var apiIdInput = el('input', { type: 'number', placeholder: '从 my.telegram.org 取得', value: draft.apiId === null || draft.apiId === undefined ? '' : String(draft.apiId) });
  apiIdInput.addEventListener('input', function () {
    var raw = apiIdInput.value.trim();
    draft.apiId = raw === '' ? null : Number(raw);
    markDirty();
  });
  apiRow.appendChild(field('api_id', apiIdInput));
  var apiHashInput = el('input', { type: 'password', placeholder: state.config.hasApiHash ? '已设置 · 留空则不修改' : '未设置', autocomplete: 'new-password' });
  apiHashInput.addEventListener('input', function () {
    if (apiHashInput.value === '') delete draft.apiHash;
    else draft.apiHash = apiHashInput.value;
    markDirty();
  });
  apiRow.appendChild(field('api_hash', apiHashInput));
  advancedBody.appendChild(apiRow);
  advancedBody.appendChild(checkbox('<b>记录卡片与按钮的调试日志</b><small>排查挂载、扫码与设置保存问题时开启。</small>', draft.debug === true, function (v) { draft.debug = v; }));
  advanced.appendChild(advancedBody);
  general.appendChild(advanced);
  form.appendChild(general);
}

function applyLoaded(body) {
  state = body;
  draft = clone(body.config);
  draft.apiHash = undefined;
  normalizeConfig(draft);
  render();
  updateSaveButton();
}

function load(options) {
  var silent = options && options.silent === true;
  if (!silent) setStatus('读取中…');
  return Promise.all([
    fetch(STATE_BASE).then(function (response) { return response.json(); }),
    ensureOptions(),
  ])
    .then(function (results) {
      var body = results[0];
      if (body.message && !body.config) { setStatus(body.message, 'error'); return false; }
      dirty = false;
      applyLoaded(body);
      setStatus(state.loggedIn ? ('已登录：' + (body.account || '') + ' · 修改后点击保存') : '未登录 —— 只能查看');
      return true;
    })
    .catch(function (error) { if (!silent) setStatus('读取失败：' + String(error), 'error'); return false; });
}

function warmLabels() {
  if (labelsWarm || !state.loggedIn) return;
  labelsWarm = true;
  fetch(SEARCH_BASE + '?q=')
    .then(function (response) { return response.json(); })
    .then(function (body) {
      var entries = Array.isArray(body.entries) ? body.entries : [];
      rememberLabels(entries);
      if (dirty || !draft) return;
      var sources = draft.sources || [];
      for (var i = 0; i < sources.length; i++) {
        sources[i].chats = hydrateList(sources[i].chats);
        sources[i].users = hydrateList(sources[i].users);
      }
      render();
    })
    .catch(function () {});
}

function save() {
  if (!dirty) return;
  for (var i = 0; i < draft.sources.length; i++) {
    if (!draft.sources[i].id || draft.sources[i].id.trim() === '') {
      setStatus('保存失败：第 ' + (i + 1) + ' 条规则缺少规则 ID', 'error');
      return;
    }
  }
  var payload = payloadFromDraft();
  setStatus('保存中…');
  document.getElementById('save').disabled = true;
  fetch(STATE_BASE, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: payload }),
  })
    .then(function (response) { return response.json(); })
    .then(function (body) {
      if (body.message) { setStatus('保存失败：' + body.message, 'error'); updateSaveButton(); return; }
      dirty = false;
      setStatus('已保存，正在确认配置已生效…');
      updateSaveButton();
      // The Host answers before it writes, because writing rebuilds the row serving this page.
      // Re-read shortly after so the operator sees the committed configuration, unless they have
      // already started another edit in the meantime.
      setTimeout(function () {
        if (dirty) { setStatus('已保存；检测到新的改动，未自动重新读取'); return; }
        load({ silent: true }).then(function (ok) {
          if (ok && !dirty) {
            setStatus('已保存并生效 · ' + (state.loggedIn ? ('已登录：' + (state.account || '')) : '未登录'));
          } else if (!ok) {
            setStatus('已提交保存；本行重建中，稍后点「重新读取」确认');
          }
        });
      }, 1400);
    })
    .catch(function (error) { setStatus('保存失败：' + String(error), 'error'); updateSaveButton(); });
}

document.getElementById('save').addEventListener('click', save);
document.getElementById('reload').addEventListener('click', function () {
  if (!dirty || confirm('放弃未保存的改动并重新读取？')) load().then(function (ok) { if (ok) warmLabels(); });
});
load().then(function (ok) { if (ok) warmLabels(); });
</script>
</body>
</html>
`;
