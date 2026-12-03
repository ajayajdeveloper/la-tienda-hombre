// The agent loop shared by both agents.
//
// An "agent" here is: a model + a system prompt + a few tools (plain async
// functions over our own database). Each turn the model either answers in text
// or asks to call tools; we run the tools, hand the results back, and repeat
// until it answers. We write this loop by hand (about 80 lines) so that every
// guardrail is visible and testable: the turn cap, input validation, error
// handling and token totals.
//
// Provider: Groq (OpenAI-compatible chat completions API, free tier).
//
// Tool shape:
//   { name, description, input_schema (JSON Schema, sent to the model),
//     schema (zod, used here to validate what the model sent), run(input) }
import Groq from 'groq-sdk'

// The model never sees `schema` or `run`; it only sees what's below.
function toApiTool({ name, description, input_schema }) {
  return { type: 'function', function: { name, description, parameters: input_schema } }
}

async function runTool(tools, call) {
  const name = call.function?.name
  const tool = tools.find((t) => t.name === name)
  if (!tool) return { error: `Unknown tool "${name}".` }

  // Arguments arrive as a JSON *string* written by the model: untrusted input,
  // exactly like a request body. It can be malformed JSON or the wrong shape.
  let args
  try {
    args = JSON.parse(call.function.arguments || '{}')
  } catch {
    return { error: 'Arguments were not valid JSON. Call the tool again with a valid JSON object.' }
  }
  // Open models often send `null` for an optional field they don't use;
  // treat that the same as leaving it out.
  const cleaned = Object.fromEntries(Object.entries(args ?? {}).filter(([, v]) => v !== null))
  const parsed = tool.schema.safeParse(cleaned)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
    return { error: `Invalid input. ${problems.join('; ')}` }
  }

  try {
    return { result: await tool.run(parsed.data), input: parsed.data }
  } catch (err) {
    // A failing tool is reported to the model (it can retry or explain), not
    // thrown, so one bad query doesn't kill the whole conversation.
    console.error(`[agent tool ${name}]`, err)
    return { error: 'The tool failed with an internal error. Tell the user you could not look this up right now.' }
  }
}

// Groq returns 400 "tool_use_failed" when the model writes a tool call it
// can't parse. That's the model's mistake, not ours: asking again usually works.
function isToolUseFailure(err) {
  return err instanceof Groq.BadRequestError && err.error?.error?.code === 'tool_use_failed'
}

/**
 * @returns {Promise<{ text: string, stopReason: string, toolCalls: {name: string, input: object}[],
 *   usage: {inputTokens: number, outputTokens: number, cachedTokens: number}, turns: number }>}
 */
export async function runAgent({ client, model, system, tools, messages, effort = 'low', maxTokens = 1500, maxTurns = 6 }) {
  const history = [{ role: 'system', content: system }, ...messages]
  const toolCalls = []
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }
  let malformedRetries = 0

  for (let turn = 1; turn <= maxTurns; turn++) {
    let response
    try {
      response = await client.chat.completions.create({
        model,
        messages: history,
        // A workflow step with no tools sends none (Groq rejects an empty list).
        ...(tools.length ? { tools: tools.map(toApiTool), tool_choice: 'auto' } : {}),
        max_completion_tokens: maxTokens,
        // Low temperature: we want facts from tools, not creativity.
        temperature: 0.3,
        // Reasoning models (gpt-oss, qwen3) think before answering. Effort
        // trades answer quality for speed and tokens (the free tier counts
        // tokens per minute). The reasoning text itself is never shown.
        ...(/gpt-oss|qwen3/.test(model) ? { reasoning_effort: effort, reasoning_format: 'hidden' } : {}),
      })
    } catch (err) {
      if (isToolUseFailure(err) && malformedRetries++ < 2) {
        turn-- // doesn't count as a turn
        continue
      }
      throw err
    }

    usage.inputTokens += response.usage?.prompt_tokens ?? 0
    usage.outputTokens += response.usage?.completion_tokens ?? 0
    usage.cachedTokens += response.usage?.prompt_tokens_details?.cached_tokens ?? 0

    const choice = response.choices?.[0]
    const message = choice?.message ?? {}
    const text = (message.content ?? '').trim()
    const calls = message.tool_calls ?? []
    const done = (stopReason, fallbackText) => ({ text: text || fallbackText, stopReason, toolCalls, usage, turns: turn })

    if (calls.length === 0) {
      // "stop", or "length" with whatever text arrived before the cap.
      return done(choice?.finish_reason ?? 'stop', 'Sorry, I could not put an answer together. Please try asking another way.')
    }

    // Append the assistant turn with its tool calls, then one "tool" message
    // per call, matched by tool_call_id. Calls in one turn run concurrently.
    history.push({ role: 'assistant', content: message.content ?? null, tool_calls: calls })
    const outcomes = await Promise.all(calls.map((call) => runTool(tools, call)))
    // Recorded in the order the model asked, not the order they finished.
    calls.forEach((call, i) => {
      const outcome = outcomes[i]
      toolCalls.push({ name: call.function?.name, input: outcome.input ?? null, error: outcome.error ?? null })
      const content = outcome.error ? JSON.stringify({ error: outcome.error }) : JSON.stringify(outcome.result)
      history.push({ role: 'tool', tool_call_id: call.id, content })
    })
  }

  // The cap is a cost and rate-limit guard: a confused model can't loop forever.
  return {
    text: 'Sorry, that took too many steps. Please ask a narrower question.',
    stopReason: 'max_turns',
    toolCalls,
    usage,
    turns: maxTurns,
  }
}

/** Map SDK errors to something safe to show a user. Most specific first. */
export function describeAiError(err) {
  if (err instanceof Groq.RateLimitError) return { status: 503, message: 'The assistant is busy right now. Please try again in a minute.' }
  if (err instanceof Groq.AuthenticationError || err instanceof Groq.PermissionDeniedError) {
    return { status: 503, message: 'The assistant is not available right now.' }
  }
  // APIConnectionError is a subclass of APIError, so it must be checked first.
  if (err instanceof Groq.APIConnectionError) return { status: 502, message: 'The assistant could not be reached. Please try again.' }
  if (err instanceof Groq.APIError) return { status: 502, message: 'The assistant could not answer. Please try again.' }
  return null
}
