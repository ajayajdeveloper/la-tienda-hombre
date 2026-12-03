// Both chat APIs accept at most 12 messages, starting with a user turn, and
// at most 4000 characters per earlier reply.
const SEND_LAST = 12
const MAX_REPLY_CHARS = 4000

/** The recent part of a chat transcript, in the shape both chat endpoints expect. */
export function recentForApi(transcript) {
  const recent = transcript.slice(-SEND_LAST)
  while (recent.length && recent[0].role !== 'user') recent.shift()
  return recent.map(({ role, content }) => ({ role, content: content.slice(0, MAX_REPLY_CHARS) }))
}
