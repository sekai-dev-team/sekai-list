export interface SseMessage {
  id?: string
  event?: string
  data: string
}

/**
 * Incremental Server-Sent Events parser.
 *
 * The server may split a frame at any byte boundary, so callers feed decoded
 * chunks as they arrive and receive complete frames only once the blank line
 * terminator has been seen. Multi-line `data:` fields are joined with `\n`.
 */
export class SseParser {
  private buffer = ''
  private id: string | undefined
  private event: string | undefined
  private data: string[] = []

  push(chunk: string): SseMessage[] {
    this.buffer += chunk
    const output: SseMessage[] = []
    while (true) {
      const match = /\r\n|\r|\n/.exec(this.buffer)
      if (!match) break
      const index = match.index
      // A trailing CR may be the first half of CRLF; wait for the next chunk.
      if (this.buffer[index] === '\r' && index === this.buffer.length - 1) break
      const width = match[0].length
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + width)
      this.processLine(line, output)
    }
    return output
  }

  flush(): SseMessage[] {
    const output: SseMessage[] = []
    if (this.buffer) {
      const line = this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer
      this.buffer = ''
      this.processLine(line, output)
    }
    this.dispatch(output)
    return output
  }

  private processLine(line: string, output: SseMessage[]): void {
    if (line === '') {
      this.dispatch(output)
      return
    }
    if (line.startsWith(':')) return
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') {
      this.data.push(value)
    } else if (field === 'id') {
      if (!value.includes('\0')) this.id = value
    } else if (field === 'event') {
      this.event = value
    }
  }

  private dispatch(output: SseMessage[]): void {
    if (this.data.length) {
      output.push({ id: this.id, event: this.event, data: this.data.join('\n') })
    }
    this.data = []
    this.event = undefined
    this.id = undefined
  }
}
