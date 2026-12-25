import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { recordingLogger } from './route-harness.ts'

const { bundledSkillFiles, parseBundledSkill, registerBundledSkills } = await import('../lib/skill.js')

/** One bundled skill file. */
function read(name: string): string {
  return readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8')
}

test('both bundled skills parse into runtime definitions with their bodies', () => {
  const readSkill = parseBundledSkill(read('telegram-read'))
  assert.equal(readSkill.name, 'telegram-read')
  assert.match(readSkill.description, /Telegram/)
  assert.equal(readSkill.source, 'bundled')
  assert.doesNotMatch(readSkill.content, /^---/)
  assert.match(readSkill.content, /telegram_chat/)
  assert.doesNotMatch(readSkill.content, /命令固定为 `node \$tg/)

  const install = parseBundledSkill(read('telegram-userbot-install'))
  assert.equal(install.name, 'telegram-userbot-install')
  assert.equal(install.source, 'bundled')
  assert.match(install.description, /安装/)
  assert.match(install.content, /dsh-im-telegram-userbot@0\.34\.13/)
  assert.match(install.content, /include:im-telegram/)
  assert.match(install.content, /api_id/)
})

test('bundledSkillFiles names every shipped skill', () => {
  const names = bundledSkillFiles().map(path => path.replace(/\\/g, '/').split('/').at(-2))
  assert.deepEqual(names.sort(), ['telegram-read', 'telegram-userbot-install'])
})

test('the shipped chat-reply preset omits plugins DSH no longer provides', () => {
  const preset = readFileSync(new URL('../presets/chat-reply.patch.yml', import.meta.url), 'utf8')
  assert.doesNotMatch(preset, /@deepseek-ai\/dsh-workflow-ptc|@deepseek-ai\/dsh-tool-workflow|workflowEngine/)
  assert.match(preset, /@deepseek-ai\/dsh-tool-subagent/)
})

test('frontmatter missing required fields is refused', () => {
  assert.throws(() => parseBundledSkill('no frontmatter'), /frontmatter/)
  assert.throws(() => parseBundledSkill('---\nname: x\n---\n\nbody\n'), /description/)
  assert.throws(() => parseBundledSkill('---\nname: x\ndescription: d\n---\n\n'), /正文/)
})

test('every bundled skill reaches a mounted registry and is released with the row', async () => {
  const registered: Array<{ name: string, source: string }> = []
  const effects: Array<() => unknown> = []
  const warnings: string[] = []
  const registry = {
    register(skill: { name: string, description: string, source: string }) {
      registered.push({ name: skill.name, source: skill.source })
      return () => {
        const index = registered.findIndex(item => item.name === skill.name)
        if (index >= 0) registered.splice(index, 1)
      }
    },
  }
  registerBundledSkills({
    get: (name: string) => (name === 'skills' ? registry : undefined),
    effect: (execute: () => () => void) => { const cleanup = execute(); effects.push(cleanup); return cleanup },
  } as never, recordingLogger(warnings))
  // Registration waits one macrotask so a hot reload's old instance can release its names first.
  await new Promise(resolveWait => setTimeout(resolveWait, 120))
  assert.deepEqual(registered.map(skill => skill.name).sort(), ['telegram-read', 'telegram-userbot-install'])
  assert.ok(registered.every(skill => skill.source === 'bundled'))
  assert.equal(warnings.length, 0)
  assert.equal(effects.length, 1)
  // The effect callback is what the host calls on row stop; it releases every registration.
  effects[0]?.()
  assert.equal(registered.length, 0)
})

test('a row stopped before the deferred registration never registers', async () => {
  const registered: string[] = []
  const effects: Array<() => unknown> = []
  const registry = {
    register(skill: { name: string }) {
      registered.push(skill.name)
      return () => {}
    },
  }
  registerBundledSkills({
    get: (name: string) => (name === 'skills' ? registry : undefined),
    effect: (execute: () => () => void) => { const cleanup = execute(); effects.push(cleanup); return cleanup },
  } as never, recordingLogger())
  effects[0]?.()
  await new Promise(resolveWait => setTimeout(resolveWait, 120))
  assert.deepEqual(registered, [])
})

test('a profile without a skill registry warns instead of failing the row', () => {
  const warnings: string[] = []
  const effects: Array<() => unknown> = []
  registerBundledSkills({
    get: () => undefined,
    effect: (dispose: () => unknown) => { effects.push(dispose); return dispose },
  } as never, recordingLogger(warnings))
  assert.equal(warnings.length, 1)
  assert.match(warnings[0] ?? '', /skills/)
  assert.equal(effects.length, 0)
})
