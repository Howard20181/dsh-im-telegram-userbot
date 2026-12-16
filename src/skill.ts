/**
 * The bundled `telegram-read` skill, registered with the host when this row starts.
 *
 * The skill file ships inside the package (`skills/telegram-read/SKILL.md`). Registering it as a
 * runtime skill means installing the plugin is enough: no manual copy into the user's skills
 * directory, and the text follows the plugin version instead of going stale beside it.
 *
 * @module dsh-im-telegram-userbot/bundled-skill
 */

import { readFileSync } from 'node:fs'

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
  /** Discovery bucket; the bundled skill reports as `bundled`. */
  source: string
}

/** The host's skill registry surface this module uses. */
interface SkillRegistry {
  register(skill: RuntimeSkill): () => void
}

/** Path of the skill shipped with the package. */
const SKILL_URL = new URL('../skills/telegram-read/SKILL.md', import.meta.url)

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
 * Register the package's skill with the host, if the host mounts a skill registry.
 *
 * @param ctx - plugin context.
 * @param logger - where a missing registry or unreadable skill is reported.
 * @returns nothing; the registration is an effect on the row.
 */
export function registerBundledSkill(ctx: SkillContext, logger: LeveledLogger): void {
  const skills = ctx.get('skills') as SkillRegistry | undefined
  if (skills === undefined || typeof skills.register !== 'function') {
    logger.warn('[telegram] 这个 profile 不提供 skills 服务，telegram-read 技能不可用')
    return
  }
  let skill: RuntimeSkill
  try {
    skill = parseBundledSkill(readFileSync(SKILL_URL, 'utf8'))
  } catch (error) {
    logger.warn(`[telegram] 读取内置技能失败：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  const dispose = skills.register(skill)
  ctx.effect(() => dispose, 'dsh-im-telegram-userbot: telegram-read skill')
}
