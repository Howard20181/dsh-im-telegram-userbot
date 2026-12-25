/**
 * Copy the row page renders, in the two languages this adapter ships.
 *
 * @module dsh-im-telegram-userbot/client/copy
 */

/** Every string the row page renders. */
export interface Copy {
  summarySet: string
  summaryUnset: string
  title: string
  lead: string
  idLabel: string
  idHint: string
  hashLabel: string
  hashHint: string
  configured: string
  unset: string
  save: string
  saving: string
  saved: string
  badId: string
  badHash: string
  readOnly: string
  failed: string
  loginTitle: string
  loginLead: string
  loginStart: string
  loginWaiting: string
  loginPassword: string
  loginPasswordHint: string
  loginSubmit: string
  loginCancel: string
  loginDone: string
  loginFailed: string
  settingsTitle: string
  settingsDialogTitle: string
  settingsLead: string
  settingsOpen: string
  settingsClose: string
  settingsHint: string
}

/** Chinese copy. */
const ZH: Copy = {
  summarySet: '已配置 api_id / api_hash',
  summaryUnset: '未配置 API 凭据',
  title: 'Telegram API 凭据',
  lead: '这两项由 my.telegram.org → API development tools 提供，是应用标识，所有账号共用；不等于账号密码，也不等于凭据记录里的登录授权（grant）。',
  idLabel: 'api_id',
  idHint: '5–10 位数字。',
  hashLabel: 'api_hash',
  hashHint: '32 位十六进制。',
  configured: '已配置，填入新值可覆盖。',
  unset: '尚未配置。',
  save: '保存到 DSH 凭据',
  saving: '保存中…',
  saved: '已保存，连接会使用新的凭据。',
  badId: 'api_id 应该是 5–10 位数字。',
  badHash: 'api_hash 应该是 32 位十六进制字符。',
  readOnly: '当前凭据存储只读，无法在这里保存。',
  failed: '保存失败',
  loginTitle: '扫码登录',
  loginLead: '用手机 Telegram「设置 → 设备 → 扫描二维码」扫这里出现的码，就为这个插件登录一个用户账号。登录产生的授权会写进 DSH 凭据，之后的连接都用它。',
  loginStart: '开始扫码',
  loginWaiting: '等待手机确认…这次不扫的话，码过期后会自动换新码。',
  loginPassword: '这个账号有两步验证密码：',
  loginPasswordHint: '提示：',
  loginSubmit: '提交',
  loginCancel: '取消',
  settingsTitle: '准入与行为',
  settingsDialogTitle: 'Telegram 设置',
  settingsLead: '注册哪些聊天、放行哪些发送者、消息交给谁回答，以及富消息与调试开关。聊天和发送者从 Telegram 里选，不用填 id。',
  settingsOpen: '打开设置页',
  settingsClose: '关闭',
  settingsHint: '设置页会在应用内打开，需要先登录账号才能读取联系人与搜索聊天。',
  loginDone: '已登录',
  loginFailed: '登录失败',
}

/** English copy. */
const EN: Copy = {
  summarySet: 'api_id / api_hash configured',
  summaryUnset: 'API credentials missing',
  title: 'Telegram API credentials',
  lead: 'Both come from my.telegram.org → API development tools. They identify the application, are shared by every account, and are neither your password nor the account grant stored in the DSH credential records.',
  idLabel: 'api_id',
  idHint: '5–10 digits.',
  hashLabel: 'api_hash',
  hashHint: '32 hexadecimal characters.',
  configured: 'Configured; entering new values replaces them.',
  unset: 'Not configured yet.',
  save: 'Save to DSH credentials',
  saving: 'Saving…',
  saved: 'Saved. The next connection uses the new pair.',
  badId: 'api_id must be 5–10 digits.',
  badHash: 'api_hash must be 32 hexadecimal characters.',
  readOnly: 'The credential store is read-only here.',
  failed: 'Save failed',
  loginTitle: 'Sign in with a QR code',
  loginLead: 'Scan the code below with Telegram on your phone (Settings → Devices → Scan a QR code) to sign a user account in for this plugin. The authorization it produces is written to the DSH credential store, and later connections reuse it.',
  loginStart: 'Show the code',
  loginWaiting: 'Waiting for the phone… an unscanned code is replaced when it expires.',
  loginPassword: 'This account uses a two-step password:',
  loginPasswordHint: 'Hint: ',
  loginSubmit: 'Submit',
  loginCancel: 'Cancel',
  loginDone: 'Signed in',
  loginFailed: 'Sign-in failed',
  settingsTitle: 'Admission and behavior',
  settingsDialogTitle: 'Telegram settings',
  settingsLead: 'Which chats are admitted, which senders may speak, who answers them, plus rich messages and debug logging. Chats and senders are picked from Telegram, so no id has to be typed.',
  settingsOpen: 'Open settings',
  settingsClose: 'Close',
  settingsHint: 'The settings page opens inside the app; signing an account in comes first, so it can read contacts and search chats.',
}

/**
 * Copy for the active language.
 * @param locale - the locale service's `current`, if any.
 * @returns Chinese copy for a `zh*` language, English otherwise.
 */
export function copyFor(locale: string | undefined): Copy {
  return String(locale ?? '').toLowerCase().startsWith('zh') ? ZH : EN
}
