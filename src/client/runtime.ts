/**
 * The two modules this bundle resolves through the loader instead of bundling.
 *
 * The emitted `lib/client.js` runs inside `window.__ModuleLoader__.load({ factory })`, so `require`
 * here is the loader's resolver, bound to the module table the running harness already serves.
 * React and the UI primitives therefore stay single instances shared with every other client
 * bundle; the build leaves both specifiers external.
 *
 * @module dsh-im-telegram-userbot/client/runtime
 */

import type * as ReactNS from 'react'
import type { LoaderRequire, UiPrimitives } from './contract.ts'

/** The loader's resolver, supplied as the emitted factory's only parameter. */
declare const require: LoaderRequire

/** React as the loader serves it. */
export const React = require('react') as typeof ReactNS

/** UI primitives as the loader serves them. */
export const ui = require('@deepseek-ai/dsh-client-ui-primitives/client') as UiPrimitives
