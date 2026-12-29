import {
  LinearApiError,
  agentErrorMessage,
  linearErrorMessage,
  streamAgentChat,
  type AgentStreamProgress,
  type AgentToolCall,
} from './linear-api.ts'

export interface AgentTurnContext {
  teamId?: string | null
  today?: string
  view?: string | null
}

export interface AgentTurnOptions {
  sessionId: string
  message: string
  context?: AgentTurnContext
  progress?: AgentStreamProgress
  signal: AbortSignal
  onDelta?: (text: string) => void
  onTool?: (call: AgentToolCall) => void
}

export type AgentTurnResult =
  | { kind: 'done'; reply: string; changed: boolean }
  | { kind: 'error'; detail: string; rawDetail?: string }
  | { kind: 'aborted' }

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function eventErrorText(detail: string): string {
  if (!detail) return 'Agent 执行失败，请稍后重试。'
  if (/[\u4e00-\u9fff]/u.test(detail)) return detail
  return linearErrorMessage(new LinearApiError(503, detail))
}

/**
 * Run one Agent turn over SSE, including reconnecting the same run when the
 * stream drops. Both the full workspace and quick input use this so they get
 * identical delta, tool, retry and error semantics.
 */
export async function runAgentTurn(options: AgentTurnOptions): Promise<AgentTurnResult> {
  const { sessionId, message, context = {}, signal, progress = { lastEventId: 0 } } = options
  let attempts = 0
  while (true) {
    let interrupted: { detail: string; rawDetail: string } | null = null
    try {
      for await (const event of streamAgentChat(sessionId, message, context, progress, signal)) {
        if (event.type === 'open') continue
        if (event.type === 'delta') {
          options.onDelta?.(event.text)
          continue
        }
        if (event.type === 'tool') {
          options.onTool?.({ name: event.name, ok: event.ok })
          continue
        }
        if (event.type === 'error') {
          interrupted = {
            detail: eventErrorText(event.detail),
            rawDetail: event.detail,
          }
          break
        }
        if (event.type === 'done') {
          return { kind: 'done', reply: event.reply, changed: event.changed }
        }
        if (event.type === 'close') break
      }
    } catch (error) {
      if (signal.aborted) return { kind: 'aborted' }
      const retryable = error instanceof LinearApiError && (error.status === 0 || error.status >= 500)
      if (retryable && progress.runId && attempts < 2) {
        attempts += 1
        await wait(350 * attempts)
        continue
      }
      return {
        kind: 'error',
        detail: agentErrorMessage(error),
        rawDetail: error instanceof LinearApiError ? error.detail : undefined,
      }
    }
    if (signal.aborted) return { kind: 'aborted' }
    if (interrupted) {
      return { kind: 'error', detail: interrupted.detail, rawDetail: interrupted.rawDetail }
    }
    if (progress.runId && attempts < 2) {
      attempts += 1
      await wait(350 * attempts)
      continue
    }
    return { kind: 'error', detail: '连接已中断，请重试。' }
  }
}
