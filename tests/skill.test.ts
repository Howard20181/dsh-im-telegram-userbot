import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { recordingLogger } from './route-harness.ts'

const { parseBundledSkill, registerBundledSkill } = await import('../lib/skill.js')

/** The skill file as it ships in the package. */
const SKILL_TEXT = readFileSync(new URL('../skills/telegram-read/SKILL.md', import.meta.url), 'utf8')

test('the bundled skill parses into a runtime definition with its body', () => {
  const skill = parseBundledSkill(SKILL_TEXT)
  assert.equal(skill.name, 'telegram-read')
  assert.match(skill.description, /Telegram/)
  assert.equal(skill.source, 'bundled')
  assert.doesNotMatch(skill.content, /^---/)
  assert.match(skill.content, /telegram_chat/)
  assert.doesNotMatch(skill.content, /命令固定为 `node \$tg/)
})

test('frontmatter missing required fields is refused', () => {
  assert.throws(() => parseBundledSkill('no frontmatter'), /frontmatter/)
  assert.throws(() => parseBundledSkill('---\nname: x\n---\n\nbody\n'), /description/)
  assert.throws(() => parseBundledSkill('---\nname: x\ndescription: d\n---\n\n'), /正文/)
})

test('the registration reaches a mounted skill registry and is released with the row', () => {
  const registered: Array<{ name: string, description: string, source: string }> = []
  const disposers: Array<() => unknown> = []
  const warnings: string[] = []
  const registry = {
    register(skill: { name: string, description: string, source: string }) {
      registered.push({ name: skill.name, description: skill.description, source: skill.source })
      return () => { registered.pop() }
    },
  }
  registerBundledSkill({
    get: (name: string) => (name === 'skills' ? registry : undefined),
    effect: (dispose: () => unknown) => { disposers.push(dispose); return dispose },
  } as never, recordingLogger(warnings))
  assert.equal(registered.length, 1)
  assert.equal(registered[0]?.name, 'telegram-read')
  assert.equal(registered[0]?.source, 'bundled')
  assert.equal(warnings.length, 0)
  assert.equal(typeof disposers[0], 'function')
  // The effect callback hands back the registry disposer; the host calls that on row stop.
  const release = disposers[0]?.() as (() => void) | undefined
  release?.()
  assert.equal(registered.length, 0)
})

test('a profile without a skill registry warns instead of failing the row', () => {
  const warnings: string[] = []
  const effects: Array<() => unknown> = []
  registerBundledSkill({
    get: () => undefined,
    effect: (dispose: () => unknown) => { effects.push(dispose); return dispose },
  } as never, recordingLogger(warnings))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /skills/)
  assert.equal(effects.length, 0)
})
