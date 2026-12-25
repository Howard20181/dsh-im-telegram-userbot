/**
 * Test harness for the built browser bundle.
 *
 * `lib/client.js` is a script DSH evaluates in the page: it registers itself through
 * `window.__ModuleLoader__.load` and takes React and the UI primitives from the loader's `require`.
 * The harness runs it the same way — a fresh VM context whose only globals are the ones the page
 * provides — and renders the sections it registers against a minimal hook runtime, so a test
 * asserts what the browser half does instead of how its source is written.
 *
 * @module dsh-im-telegram-userbot/tests/client-harness
 */

import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

/** A function component, as the minimal renderer understands it. */
export type Component = (props: Record<string, unknown>) => unknown

/** An element `createElement` produced; `key` stays off `props`, as React keeps it. */
export interface Element {
  type: Component | string
  key: string | null
  props: Record<string, unknown>
}

/** A committed node: a host element with its children expanded, or a text node. */
export interface HostNode {
  type: string
  props: Record<string, unknown>
  children: RenderedNode[]
}

/** What a committed tree holds. */
export type RenderedNode = HostNode | string

/** One effect the renderer owes, and what it left behind. */
interface EffectSlot {
  deps: unknown[] | undefined
  cleanup: (() => void) | undefined
  pending: (() => void | (() => void)) | undefined
}

/** One mounted component's hook storage. */
  interface Instance {
    type: Component
    states: unknown[]
    effects: EffectSlot[]
    memos: { deps: unknown[] | undefined; value: unknown }[]
    refs: { current: unknown }[]
  }

/** The React surface this bundle uses. */
export interface Runtime {
  createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => Element
  useState: <S>(initial: S | (() => S)) => [S, (next: S | ((previous: S) => S)) => void]
    useCallback: <F>(callback: F, deps?: unknown[]) => F
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => void
    useRef: <T>(initial: T) => { current: T }
  /** Renders `component` and returns the handles a test drives it through. */
  mount: (component: Component, props: Record<string, unknown>) => Mounted
}

/** A mounted section, as a test observes and drives it. */
export interface Mounted {
  /** The committed tree, in document order. */
  nodes: () => RenderedNode[]
  /** Every text node in the tree. */
  texts: () => string[]
  /** Every host node of one type, in document order. */
  findAll: (type: string) => HostNode[]
  /** The first host node of one type. */
  find: (type: string) => HostNode
  /** Re-renders if a state setter ran since the last render. */
  flush: () => void
  /** Lets the section's pending promises settle, then renders. */
  settle: () => Promise<void>
}

/** What the bundle passes to `fetch`: the two request fields it sets. */
export interface FetchInit {
  method?: string
  credentials?: string
  headers?: Record<string, string>
  body?: string
}

/** What the bundle reads off a `fetch` answer. */
export interface FetchAnswer {
  ok: boolean
  status: number
  json: () => Promise<unknown>
}

/** Browser globals the bundle reads at runtime. */
export interface BrowserGlobals {
  fetch: (input: string, init?: FetchInit) => Promise<FetchAnswer>
  setInterval: (callback: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
  open: (url: string, target: string, features: string) => void
}

/** One client bundle as the loader captured it, plus the runtime its sections run against. */
export interface LoadedClientBundle {
  /** The id the bundle registered under. */
  id: string
  /** The registration's `meta`. */
  meta: () => { stylesheets: Record<string, { text: () => string }> }
  /** What the emitted factory returned. */
  exports: { apply: (ctx: unknown) => void; inject: readonly string[] }
  /** The React surface the bundle resolved. */
  runtime: Runtime
}

/** The element type the harness uses for a primitive it stands in for. */
const BUTTON = 'button'
const SECRET_FIELD = 'field'

/** Dependencies the emitted factory must never inline. */
const RUNTIME_SPECIFIER = 'react'
const PRIMITIVES_SPECIFIER = '@deepseek-ai/dsh-client-ui-primitives/client'

/**
 * The minimal hook runtime: one hook cursor per component render, effects committed after the tree
 * is built, and state setters that ask for another pass.
 * @returns the runtime object the bundle resolves as `react`, with `mount` for the harness.
 */
function createRuntime(): Runtime {
  let current: Instance | undefined
  let cursor = 0
  let dirty = false
  const instances = new Map<Component, Instance>()

  const createElement = (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): Element => {
    const merged: Record<string, unknown> = { ...(props ?? {}) }
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    const key = typeof merged.key === 'string' ? merged.key : null
    delete merged.key
    return { type: type as Component | string, key, props: merged }
  }

  const instanceOf = (type: Component): Instance => {
    const existing = instances.get(type)
    if (existing !== undefined) return existing
      const created: Instance = { type, states: [], effects: [], memos: [], refs: [] }
    instances.set(type, created)
    return created
  }

  const useState = <S>(initial: S | (() => S)): [S, (next: S | ((previous: S) => S)) => void] => {
    if (current === undefined) throw new Error('a hook ran outside a component render')
    const instance = current
    const index = cursor
    cursor += 1
    if (!(index in instance.states)) {
      instance.states[index] = typeof initial === 'function' ? (initial as () => S)() : initial
    }
    const set = (next: S | ((previous: S) => S)): void => {
      const previous = instance.states[index] as S
      const value = typeof next === 'function' ? (next as (seen: S) => S)(previous) : next
      if (Object.is(previous, value)) return
      instance.states[index] = value
      dirty = true
    }
    return [instance.states[index] as S, set]
  }

  /** Whether a dependency list has to invalidate the value it guards. */
  const stale = (previous: unknown[] | undefined, deps: unknown[] | undefined): boolean =>
    deps === undefined
    || previous === undefined
    || deps.length !== previous.length
    || deps.some((dep, at) => !Object.is(dep, previous[at]))

  const useCallback = <F>(callback: F, deps?: unknown[]): F => {
    if (current === undefined) throw new Error('a hook ran outside a component render')
    const instance = current
    const index = cursor
    cursor += 1
    const existing = instance.memos[index]
    if (existing !== undefined && !stale(existing.deps, deps)) return existing.value as F
    instance.memos[index] = { deps, value: callback }
    return callback
  }

  const useEffect = (effect: () => void | (() => void), deps?: unknown[]): void => {
    if (current === undefined) throw new Error('a hook ran outside a component render')
    const instance = current
    const index = cursor
    cursor += 1
    const slot: EffectSlot = instance.effects[index] ?? { deps: undefined, cleanup: undefined, pending: undefined }
    instance.effects[index] = slot
    const changed = stale(slot.deps, deps)
    slot.deps = deps
    if (changed) slot.pending = effect
  }

  const useRef = <T>(initial: T): { current: T } => {
    if (current === undefined) throw new Error('a hook ran outside a component render')
    const instance = current
    const index = cursor
    cursor += 1
    if (!(index in instance.refs)) instance.refs[index] = { current: initial }
    return instance.refs[index] as { current: T }
  }

  const renderComponent = (type: Component, props: Record<string, unknown>): unknown => {
    const instance = instanceOf(type)
    const outer = current
    current = instance
    cursor = 0
    try {
      return type(props)
    } finally {
      current = outer
    }
  }

  const expand = (node: unknown): RenderedNode[] => {
    if (node === null || node === undefined || typeof node === 'boolean') return []
    if (Array.isArray(node)) return node.flatMap(child => expand(child))
    if (typeof node === 'string') return [node]
    if (typeof node === 'number') return [String(node)]
    const element = node as Element
    if (typeof element.type === 'function') return expand(renderComponent(element.type, element.props))
    return [{ type: element.type, props: element.props, children: expand(element.props.children) }]
  }

  const commit = (): void => {
    for (const instance of instances.values()) {
      for (const slot of instance.effects as (EffectSlot | undefined)[]) {
        if (slot === undefined) continue
        const effect = slot.pending
        if (effect === undefined) continue
        slot.pending = undefined
        const cleanup = slot.cleanup
        slot.cleanup = undefined
        if (cleanup !== undefined) cleanup()
        const next = effect()
        slot.cleanup = typeof next === 'function' ? next : undefined
      }
    }
  }

  const flatten = (nodes: RenderedNode[], into: HostNode[] = []): HostNode[] => {
    for (const node of nodes) {
      if (typeof node === 'string') continue
      into.push(node)
      flatten(node.children, into)
    }
    return into
  }

  const texts = (nodes: RenderedNode[], into: string[] = []): string[] => {
    for (const node of nodes) {
      if (typeof node === 'string') into.push(node)
      else texts(node.children, into)
    }
    return into
  }

  const mount = (component: Component, props: Record<string, unknown>): Mounted => {
    let tree: RenderedNode[] = []
    const render = (): void => {
      for (let pass = 0; pass < 32; pass += 1) {
        dirty = false
        tree = expand(createElement(component, props))
        commit()
        if (!dirty) return
      }
    }
    render()
    const flush = (): void => {
      if (!dirty) return
      render()
    }
    const settle = async (): Promise<void> => {
      for (let pass = 0; pass < 8; pass += 1) {
        await new Promise<void>(resolve => { setTimeout(resolve, 0) })
        if (dirty) {
          render()
          continue
        }
        // Two quiet ticks mean the section's pending promises have all run.
        if (pass > 0) return
      }
    }
    return {
      nodes: () => tree,
      texts: () => texts(tree),
      findAll: (type: string) => flatten(tree).filter(node => node.type === type),
      find: (type: string) => {
        const found = flatten(tree).find(node => node.type === type)
        if (found === undefined) throw new Error(`no ${type} node in the rendered section`)
        return found
      },
      flush,
      settle,
    }
  }

  return { createElement, useState, useCallback, useEffect, useRef, mount }
}

/** The serialized element a primitive returns, so tests can read its props. */
const primitiveUi = {
  /** Stands in for the primitives' `Button`. */
  Button: (props: Record<string, unknown>, runtime: Runtime): Element => runtime.createElement(BUTTON, props),
  /** Stands in for the primitives' official `Input`. */
  Input: (props: Record<string, unknown>, runtime: Runtime): Element => runtime.createElement('input', props),
  /** Stands in for the primitives' official `Switch`. */
  Switch: (props: Record<string, unknown>, runtime: Runtime): Element => runtime.createElement(BUTTON, {
    type: 'button',
    role: 'switch',
    'aria-checked': props.checked === true,
    'aria-label': props.label,
    onClick: () => { if (typeof props.onChange === 'function') (props.onChange as (next: boolean) => void)(props.checked !== true) },
  }),
  /** Stands in for the primitives' official `Menu`, showing the anchor and, when open, its rows. */
  Menu: (props: Record<string, unknown>, runtime: Runtime): Element => {
    const children: unknown[] = [props.anchor]
    if (props.open === true && Array.isArray(props.items)) {
      for (const item of props.items as Array<{ id: string; label: unknown; disabled?: boolean }>) {
        children.push(runtime.createElement(BUTTON, {
          key: item.id,
          role: 'menuitem',
          type: 'button',
          disabled: item.disabled === true,
          onClick: () => {
            if (typeof props.onSelect === 'function') (props.onSelect as (id: string) => void)(item.id)
            if (typeof props.onClose === 'function') (props.onClose as () => void)()
          },
        }, item.label))
      }
    }
    return runtime.createElement('div', { className: 'dsh-telegram-menu' }, ...children)
  },
  /** Stands in for the official chevron icon. */
  IconChevronDownOutlineRegular: (props: Record<string, unknown>, runtime: Runtime): Element => runtime.createElement('span', {
    className: 'dsh-telegram-icon',
    'aria-hidden': 'true',
    children: '⌄',
  }),
  /** Stands in for the primitives' portaled `Modal`, rendering its dialog in the tree when open. */
  Modal: (props: Record<string, unknown>, runtime: Runtime): Element => props.open === true
    ? runtime.createElement('div', {
      role: 'dialog',
      'aria-label': props.title,
      className: props.className,
      children: props.children,
    })
    : runtime.createElement('div', { role: 'dialog', hidden: true }),
  /** Stands in for the primitives' `SettingsSecretField`. */
  SettingsSecretField: (props: Record<string, unknown>, runtime: Runtime): Element => runtime.createElement(SECRET_FIELD, props),
}

/**
 * Loads the built bundle the way the page does: evaluate the script, capture its registration,
 * then run its factory with a `require` that serves React and the UI primitives.
 * @param globals - browser globals the sections read; each has a loud default.
 * @returns the captured registration and the runtime its sections run against.
 */
export function loadClientBundle(globals: Partial<BrowserGlobals> = {}): LoadedClientBundle {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const runtime = createRuntime()
  let captured: { id: string; factory: (require: (specifier: string) => unknown) => Record<string, unknown>, meta: () => { stylesheets: Record<string, { text: () => string }> } } | undefined

  const page = {
    __ModuleLoader__: {
      load: (entry: typeof captured) => { captured = entry },
    },
    open: globals.open ?? (() => { throw new Error('the bundle opened a window without a fake') }),
  }
  const sandbox = {
    window: page,
    fetch: globals.fetch ?? (() => { throw new Error('the bundle fetched without a fake') }),
    setInterval: globals.setInterval ?? (() => { throw new Error('the bundle started a timer without a fake') }),
    clearInterval: globals.clearInterval ?? (() => { throw new Error('the bundle cleared a timer without a fake') }),
  }
  runInContext(source, createContext(sandbox), { filename: 'lib/client.js' })
  if (captured === undefined) throw new Error('the bundle never registered with window.__ModuleLoader__')

  const entry = captured
  const primitives = {
    Button: (props: Record<string, unknown>) => primitiveUi.Button(props, runtime),
    Input: (props: Record<string, unknown>) => primitiveUi.Input(props, runtime),
    Switch: (props: Record<string, unknown>) => primitiveUi.Switch(props, runtime),
    Menu: (props: Record<string, unknown>) => primitiveUi.Menu(props, runtime),
    IconChevronDownOutlineRegular: (props: Record<string, unknown>) => primitiveUi.IconChevronDownOutlineRegular(props, runtime),
    Modal: (props: Record<string, unknown>) => primitiveUi.Modal(props, runtime),
    SettingsSecretField: (props: Record<string, unknown>) => primitiveUi.SettingsSecretField(props, runtime),
  }
  const require = (specifier: string): unknown => {
    if (specifier === RUNTIME_SPECIFIER) return runtime
    if (specifier === PRIMITIVES_SPECIFIER) return primitives
    throw new Error(`the bundle required ${specifier}, which the loader does not serve`)
  }
  const exports = entry.factory(require) as LoadedClientBundle['exports']
  return { id: entry.id, meta: entry.meta, exports, runtime }
}

/** One credential write the section attempted. */
export interface CredentialWrite {
  ref: string
  value: string
}

/** A stand-in for the credentials Remote namespace. */
export interface FakeCredentials {
  /** The `remote` service to inject. */
  remote: {
    credentials: {
      describe: (refs: string[]) => Promise<{ ok: true; value: Record<string, { configured: boolean; writable: boolean }> }>
      set: (ref: string, value: string) => Promise<{ ok: true } | { ok: false; message: string }>
    }
    $on: (event: string, listener: (ref: string) => void) => () => void
  }
  /** Each `set`, in call order. */
  writes: CredentialWrite[]
  /** Each `describe` batch, in call order. */
  describes: string[][]
  /** Runs every `credentials/reference-updated` listener, as the Host would. */
  notify: (ref: string) => void
  /** Repoints what `describe` reports from now on, as storing the pair elsewhere would. */
  store: (next: { configured?: boolean; writable?: boolean }) => void
}

/**
 * Builds the credentials namespace the section reads.
 * @param options - the stored state the Host reports, and a refusal for `set`.
 * @returns the fake namespace and the record of what the section asked it to do.
 */
export function createCredentials(options: {
  configured?: boolean
  writable?: boolean
  refuse?: { message: string }
} = {}): FakeCredentials {
  const writes: CredentialWrite[] = []
  const describes: string[][] = []
  const listeners: ((ref: string) => void)[] = []
  const stored = { configured: options.configured ?? false, writable: options.writable ?? true }
  return {
    remote: {
      credentials: {
        describe: async (refs: string[]) => {
          describes.push([...refs])
          return {
            ok: true as const,
            value: Object.fromEntries(refs.map(ref => [ref, { ...stored }])),
          }
        },
        set: async (ref: string, value: string) => {
          writes.push({ ref, value })
          const refusal = options.refuse
          return refusal === undefined ? { ok: true as const } : { ok: false as const, message: refusal.message }
        },
      },
      $on: (event: string, listener: (ref: string) => void) => {
        if (event !== 'credentials/reference-updated') throw new Error(`the section listened to ${event}`)
        listeners.push(listener)
        return () => {
          const at = listeners.indexOf(listener)
          if (at >= 0) listeners.splice(at, 1)
        }
      },
    },
    writes,
    describes,
    notify: (ref: string) => {
      for (const listener of [...listeners]) listener(ref)
    },
    store: (next) => {
      Object.assign(stored, next)
    },
  }
}

/** What `apply` registered, and the context it was handed. */
export interface AppliedClient {
  /** The slot the registration went to. */
  injections: string[]
  /** The labels of the effects `apply` installed. */
  effects: string[]
  /** The row-config registration the bundle made. */
  registration: { name: string; key: string; inject: () => { ctx: unknown } }
  /** The section the bundle registers for that row. */
  component: Component
  /** The context the registration injected into the section. */
  ctx: Record<string, unknown>
}

/**
 * Runs the bundle's `apply` against a context that records its registrations.
 * @param bundle - the loaded bundle.
 * @param options - the active locale and the credentials namespace to inject.
 * @returns what the bundle registered.
 */
export function applyClient(
  bundle: LoadedClientBundle,
  options: { locale?: string; credentials?: FakeCredentials } = {},
): AppliedClient {
  const credentials = options.credentials ?? createCredentials()
  const injections: string[] = []
  const effects: string[] = []
  let registration: AppliedClient['registration'] | undefined
  let component: Component | undefined
  const ctx = {
    locale: { current: options.locale ?? 'zh' },
    remote: credentials.remote,
    slots: {
      inject: (name: string, callback: () => () => void) => {
        injections.push(name)
        return callback()
      },
      register: (spec: AppliedClient['registration'], section: Component) => {
        registration = spec
        component = section
        return () => {}
      },
    },
    effect: (callback: () => () => void, label: string) => {
      effects.push(label)
      return callback()
    },
  }
  bundle.exports.apply(ctx)
  if (registration === undefined || component === undefined) throw new Error('apply registered no row page')
  return { injections, effects, registration, component, ctx }
}

/** One row page, loaded, applied, and mounted. */
export interface RowPage {
  /** The loaded bundle. */
  bundle: LoadedClientBundle
  /** What `apply` registered. */
  applied: AppliedClient
  /** The mounted section. */
  mounted: Mounted
}

/**
 * Loads the bundle, runs its `apply`, and mounts the registered row page.
 * @param options - the active locale, the credentials namespace, the view asked for, and browser globals.
 * @returns the bundle, its registration, and the mounted section.
 */
export function mountRowPage(options: {
  locale?: string
  credentials?: FakeCredentials
  view?: string
  globals?: Partial<BrowserGlobals>
} = {}): RowPage {
  const bundle = loadClientBundle(options.globals)
  const applied = applyClient(bundle, { locale: options.locale, credentials: options.credentials })
  const mounted = bundle.runtime.mount(applied.component, {
    ...applied.registration.inject(),
    view: options.view ?? 'row',
  })
  return { bundle, applied, mounted }
}

/**
 * Every text node under one node, joined.
 * @param node - the host node.
 * @returns the text it renders.
 */
export function textOf(node: HostNode): string {
  return node.children.map(child => (typeof child === 'string' ? child : textOf(child))).join('')
}

/** A button on the row page. */
export interface ButtonControl {
  /** The rendered label. */
  label: string
  /** Whether the section disabled it. */
  disabled: boolean
  /** Runs the section's handler and renders its result. */
  click: () => void
}

/**
 * Every button the section rendered, in document order.
 * @param mounted - the mounted section.
 * @returns the buttons, with their handler.
 */
export function buttons(mounted: Mounted): ButtonControl[] {
  return mounted.findAll('button').map(node => ({
    label: textOf(node),
    disabled: node.props.disabled === true,
    click: () => {
      const onClick = node.props.onClick
      if (typeof onClick !== 'function') throw new Error(`the ${textOf(node)} button has no click action`)
      onClick()
      mounted.flush()
    },
  }))
}

/**
 * The button carrying one label.
 * @param mounted - the mounted section.
 * @param label - the rendered label.
 * @returns that button.
 */
export function button(mounted: Mounted, label: string): ButtonControl {
  const rendered = buttons(mounted)
  const found = rendered.find(candidate => candidate.label === label)
  if (found === undefined) {
    throw new Error(`no button labelled ${label}; the section rendered ${rendered.map(entry => entry.label).join(' | ')}`)
  }
  return found
}

/** A credential or password field on the row page. */
export interface SecretFieldControl {
  /** The input id the section gave the control. */
  id: string
  /** The visible label. */
  label: string
  /** The draft the section currently shows. */
  text: string
  /** Whether the section disabled it. */
  disabled: boolean
  /** Reports one keystroke and renders the result. */
  edit: (text: string) => void
}

/**
 * Every field the section rendered, in document order.
 * @param mounted - the mounted section.
 * @returns the fields, with their edit handler.
 */
export function secretFields(mounted: Mounted): SecretFieldControl[] {
  return mounted.findAll('field').map(node => ({
    id: typeof node.props.id === 'string' ? node.props.id : '',
    label: typeof node.props.label === 'string' ? node.props.label : '',
    text: typeof node.props.text === 'string' ? node.props.text : '',
    disabled: node.props.disabled === true,
    edit: (text: string) => {
      const onEdit = node.props.onEdit
      if (typeof onEdit !== 'function') throw new Error(`the ${String(node.props.id)} field has no edit handler`)
      onEdit(text)
      mounted.flush()
    },
  }))
}

/**
 * The field carrying one input id.
 * @param mounted - the mounted section.
 * @param id - the input id.
 * @returns that field.
 */
export function secretField(mounted: Mounted, id: string): SecretFieldControl {
  const rendered = secretFields(mounted)
  const found = rendered.find(candidate => candidate.id === id)
  if (found === undefined) {
    throw new Error(`no field with id ${id}; the section rendered ${rendered.map(entry => entry.id).join(' | ')}`)
  }
  return found
}

/**
 * The image the sign-in panel drew.
 * @param mounted - the mounted section.
 * @returns its address and alternate text.
 */
export function image(mounted: Mounted): { src: string; alt: string } {
  const node = mounted.find('img')
  return {
    src: typeof node.props.src === 'string' ? node.props.src : '',
    alt: typeof node.props.alt === 'string' ? node.props.alt : '',
  }
}

/**
 * The paragraphs of one class.
 * @param mounted - the mounted section.
 * @param className - the class the section gave them.
 * @returns their text, in document order.
 */
export function paragraphs(mounted: Mounted, className: string): string[] {
  return mounted.findAll('p').filter(node => node.props.className === className).map(textOf)
}
