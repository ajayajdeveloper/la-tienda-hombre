// The request shape both chats share (shopping assistant and inventory analyst).
//
// The browser keeps the transcript and sends the recent part each time, so the
// server stores nothing about the conversation (no table, no session). Old
// turns are sent as plain text, without the model's tool calls.
import { z } from 'zod'

export const MAX_MESSAGES = 12

export const chatMessages = z
  .array(
    z.object({
      role: z.enum(['user', 'assistant']),
      // Assistant turns can be long reports; the 12-message cap bounds the total.
      content: z.string().trim().min(1).max(4000),
    })
  )
  .min(1)
  .max(MAX_MESSAGES)
  .refine((messages) => messages.every((m, i) => m.role === (i % 2 === 0 ? 'user' : 'assistant')), {
    message: 'messages must alternate user, assistant, user... starting with user',
  })
  // zod still runs refinements when an inner check (like .min(1)) has failed,
  // so these must cope with an empty array: `?.` avoids a TypeError -> 500.
  .refine((messages) => messages.at(-1)?.role === 'user', { message: 'the last message must be from the user' })
  // What a person types is shorter; only the model's own replies may be long.
  .refine((messages) => messages.every((m) => m.role === 'assistant' || m.content.length <= 1500), {
    message: 'a question can be at most 1500 characters',
  })
