/**
 * @module dsh-im-telegram-userbot/client/message
 */

/**
 * The text to show for a rejected call.
 * @param error - the rejection reason, whose type is unknown by definition.
 * @returns the message of an `Error`, or the string form of anything else.
 */
export function failureText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
