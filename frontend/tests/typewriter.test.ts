import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Typewriter } from '../src/typewriter.ts'

async function waitUntil(check: () => boolean, timeout = 1000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for typewriter')
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

test('typewriter reveals streamed text gradually and reports when drained', async () => {
  const updates: string[] = []
  let drained = 0
  const writer = new Typewriter({
    intervalMs: 1,
    onUpdate: (visible) => updates.push(visible),
    onDrained: () => {
      drained += 1
    },
  })
  writer.push('你好')
  writer.push('，世界')
  assert.equal(writer.visible, '')
  writer.finish()
  await waitUntil(() => drained === 1)
  assert.ok(updates.length > 1)
  assert.equal(updates.at(-1), '你好，世界')
  assert.equal(writer.visible, '你好，世界')
  assert.equal(writer.active, false)
})

test('typewriter immediate mode updates synchronously and stops on abort', () => {
  const updates: string[] = []
  let drained = 0
  const writer = new Typewriter({
    immediate: true,
    onUpdate: (visible) => updates.push(visible),
    onDrained: () => {
      drained += 1
    },
  })
  writer.push('第一句')
  writer.finish()
  assert.deepEqual(updates, ['第一句'])
  assert.equal(drained, 1)

  const stopped: string[] = []
  const aborted = new Typewriter({
    intervalMs: 1,
    onUpdate: (visible) => stopped.push(visible),
  })
  aborted.push('不会显示')
  aborted.stop()
  assert.equal(aborted.visible, '')
  assert.equal(aborted.active, false)
  aborted.push('仍然不会显示')
  assert.deepEqual(stopped, [])
})
