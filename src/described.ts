/**
 * The plain-data vocabulary one Telegram message is described into.
 *
 * `scripts/mtcute-client.mts` reads Telegram through the official client and describes what it
 * finds in these terms; nothing here interprets the platform, so this module carries types only.
 *
 * @module dsh-im-telegram-userbot/described
 */

/** The chat one message belongs to. */
export interface DescribedChat {
  /** Telegram's marked chat id: `123` a user, `-123` a basic group, `-100123` a supergroup or channel. */
  id: number
  /** `user` for a private chat, `group` or `channel` otherwise. */
  kind: string
  /** Title of a group or channel; absent for a private chat. */
  title?: string
  /** A public channel's username; absent on a chat without one. */
  username?: string
}

/** The account that posted one message. */
export interface DescribedSender {
  /** Numeric user id. */
  id: number
  /** Display name. */
  name?: string
  /** Username without `@`. */
  username?: string
  /** Whether the sender is a bot account. */
  isBot?: boolean
  /** A group's hidden administrator, whose name the platform withholds. */
  anonymous?: boolean
  /** The title the sender signed this message with, when it differs from the member rank. */
  rank?: string
}

/** One text entity: `offset` and `length` count UTF-16 code units into the message text. */
export interface DescribedEntity {
  /** Entity type as the platform names it, such as `bold`, `text_link` or `mention`. */
  type: string
  /** Offset of the covered text. */
  offset: number
  /** Length of the covered text. */
  length: number
  /** The user of a `text_mention`. */
  userId?: number
  /** The target of a `text_link`. */
  url?: string
}

/** The media attachment of one message. */
export interface DescribedMedia {
  /** `photo`, `sticker`, `video`, `video_note`, `animation`, `voice`, `audio` or `document`. */
  kind: string
  /** File name the platform reports, when it has one. */
  name?: string
  /** MIME type. */
  mime?: string
  /** Size in bytes. */
  size?: number
  /** Width in pixels, for visual media. */
  width?: number
  /** Height in pixels, for visual media. */
  height?: number
  /** Duration in seconds, for timed media. */
  duration?: number
}

/** One platform message. */
export interface DescribedMessage {
  /** Message id inside its chat. */
  id: number
  /** Its chat. */
  chat: DescribedChat
  /** Who posted it. */
  sender?: DescribedSender
  /** Milliseconds since the epoch. */
  date?: number
  /** Plain text of the message. */
  text?: string
  /** Entities covering that text. */
  entities?: DescribedEntity[]
  /** Its media attachment, or null when it has none. */
  media?: DescribedMedia | null
  /** The message this one answers. */
  replyToId?: number
  /** The forum topic it is posted in. */
  threadId?: number
}
