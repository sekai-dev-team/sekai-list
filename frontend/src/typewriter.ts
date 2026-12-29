export interface TypewriterOptions {
  /** Reveal every pushed character immediately, used for reduced-motion or tests. */
  immediate?: boolean
  intervalMs?: number
  onUpdate?: (visible: string) => void
  onDrained?: () => void
}

/**
 * Reveals streamed text progressively. Deltas enter a queue; a timer drains the
 * queue one or a few characters at a time so the UI reads like typing even when
 * the model emits large chunks.
 */
export class Typewriter {
  private queue: string[] = []
  private visibleText = ''
  private timer: ReturnType<typeof setTimeout> | null = null
  private finished = false
  private stopped = false
  private drained = false
  private readonly options: TypewriterOptions
  private readonly intervalMs: number

  constructor(options: TypewriterOptions = {}) {
    this.options = options
    this.intervalMs = options.intervalMs ?? 16
  }

  get visible(): string {
    return this.visibleText
  }

  get active(): boolean {
    return !this.stopped && (this.queue.length > 0 || this.timer !== null)
  }

  push(text: string): void {
    if (!text || this.stopped) return
    if (this.options.immediate) {
      this.visibleText += text
      this.options.onUpdate?.(this.visibleText)
      return
    }
    for (const character of text) this.queue.push(character)
    this.schedule()
  }

  finish(): void {
    if (this.stopped || this.drained) return
    this.finished = true
    if (!this.queue.length) {
      this.markDrained()
      return
    }
    this.schedule()
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.queue = []
    this.stopped = true
    this.finished = false
  }

  private schedule(): void {
    if (this.stopped || this.timer !== null || !this.queue.length) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.tick()
    }, this.intervalMs)
  }

  private tick(): void {
    if (this.stopped || !this.queue.length) return
    const backlog = this.queue.length
    const count = this.finished
      ? Math.max(1, Math.ceil(backlog / 20))
      : backlog > 120
        ? Math.max(1, Math.ceil(backlog / 60))
        : 1
    this.visibleText += this.queue.splice(0, count).join('')
    this.options.onUpdate?.(this.visibleText)
    if (this.queue.length) {
      this.schedule()
      return
    }
    if (this.finished) this.markDrained()
  }

  private markDrained(): void {
    if (this.drained || this.stopped) return
    this.drained = true
    this.finished = false
    this.options.onDrained?.()
  }
}
