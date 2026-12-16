/**
 * The skills bundled with this package, registered with the host when this row starts.
 *
 * The files ship under `skills/<name>/SKILL.md`: `telegram-read` teaches the read-and-reply workflow,
 * and `telegram-userbot-install` walks a user through installing and connecting the plugin. Registering
 * them as runtime skills means installing the plugin is enough: no manual copy into the user's skills
 * directory, and the text follows the plugin version instead of going stale beside it.
 *
 * @module dsh-im-telegram-userbot/bundled-skill
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { LeveledLogger } from './log.ts'
import type { ServiceContext } from './credentials.ts'

/** The lifecycle seam the registration is an effect on. */
export interface SkillContext extends ServiceContext {
  /**
   * @param dispose - runs when the row stops.
   * @param label - what the effect is for, in diagnostics.
   * @returns whatever the context returns for the effect.
   */
  effect(dispose: () => unknown, label: string): unknown
}

/** One skill definition accepted by the host's runtime skill registry. */
export interface RuntimeSkill {
  /** Kebab-case skill name. */
  name: string
  /** Routing description shown to the model. */
  description: string
  /** Markdown instruction body after frontmatter removal. */
  content: string
  /** Discovery bucket; the bundled skills report as `bundled`. */
  source: string
}

/** The host's skill registry surface this module uses. */
interface SkillRegistry {
  register(skill: RuntimeSkill): () => void
}

/** Directory holding the package's skills. */
const SKILLS_DIR = fileURLToPath(new URL('../skills/', import.meta.url))

/**
 * Parse one bundle file's frontmatter and body.
 *
 * Only the two fields the catalog needs (`name`, `description`) are read; the rest of the
 * frontmatter is metadata the host does not require for a runtime skill.
 *
 * @param text - the file contents.
 * @returns the skill definition.
 * @throws Error when the file lacks usable frontmatter or a non-empty description.
 */
export function parseBundledSkill(text: string): RuntimeSkill {
  const normalized = text.replace(/\r\n/g, '\n')
  if (!normalized.startsWith('---\n')) throw new Error('SKILL.md 缺少 frontmatter')
  const end = normalized.indexOf('\n---\n', 4)
  if (end < 0) throw new Error('SKILL.md 的 frontmatter 没有结束标记')
  const front = normalized.slice(4, end)
  const body = normalized.slice(end + 5).trimStart()
  const fields = new Map<string, string>()
  for (const line of front.split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }
  const name = fields.get('name') ?? ''
  const description = fields.get('description') ?? ''
  if (name === '') throw new Error('SKILL.md 缺少 name')
  if (description === '') throw new Error('SKILL.md 缺少 description')
  if (body.trim() === '') throw new Error('SKILL.md 正文为空')
  return { name, description, content: body, source: 'bundled' }
}

/**
 * The bundled skill directories, in stable order.
 *
 * @param directory - the skills root; defaults to the package's own `skills/`.
 * @returns one `SKILL.md` path per directory, sorted by directory name.
 */
export function bundledSkillFiles(directory: string = SKILLS_DIR): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
    .map(name => join(directory, name, 'SKILL.md'))
}

/**
 * Register every bundled skill with the host, if the host mounts a skill registry.
 *
 * @param ctx - plugin context.
 * @param logger - where a missing registry or an unreadable skill is reported.
 * @returns nothing; the registrations are effects on the row.
 */
export function registerBundledSkills(ctx: SkillContext, logger: LeveledLogger): void {
  const skills = ctx.get('skills') as SkillRegistry | undefined
  if (skills === undefined || typeof skills.register !== 'function') {
    logger.warn('[telegram] 这个 profile 不提供 skills 服务，随包技能不可用')
    return
  }
  let files: string[]
  try {
    files = bundledSkillFiles()
  } catch (error) {
    logger.warn(`[telegram] 读取内置技能目录失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const parsed: RuntimeSkill[] = []
  for (const file of files) {
    try {
      parsed.push(parseBundledSkill(readFileSync(file, 'utf8')))
    } catch (error) {
      logger.warn(`[telegram] 读取内置技能 ${file} 失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (parsed.length === 0) return
  // A hot reload starts the new instance before the old one is torn down. The registry keeps the
  // first runtime registration of a name and ignores a duplicate, then the old instance's
  // disposer removes that winner — leaving no skill at all. Registering one macrotask later lets
  // the old instance finish releasing its names first; a fresh start is unaffected.
  const disposers: Array<() => void> = []
  let disposed = false
  const timer = setTimeout(() => {
    if (disposed) return
    for (const skill of parsed) disposers.push(skills.register(skill))
    logger.info(`[telegram] 已注册随包技能：${parsed.map(skill => skill.name).join('、')}`)
  }, 50)
  ctx.effect(() => () => {
    disposed = true
    clearTimeout(timer)
    for (const dispose of disposers) dispose()
  }, 'dsh-im-telegram-userbot: bundled skills')
}
