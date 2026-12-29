import test from 'node:test'
import assert from 'node:assert/strict'
import { parseQuickInput, splitTagNames } from '../src/nl.ts'

test('quick create extracts date, tags, project-free title and strips lead verbs', () => {
  assert.deepEqual(parseQuickInput('明天整理资料 #重要 #待复盘'), {
    kind: 'create',
    title: '整理资料',
    tags: ['重要', '待复盘'],
    dueWord: '明天',
  })
  assert.deepEqual(parseQuickInput('帮我添加任务：今天 写周报。'), {
    kind: 'create',
    title: '写周报',
    tags: [],
    dueWord: '今天',
  })
})

test('quick create keeps punctuation inside the title and empties when only tags remain', () => {
  const parsed = parseQuickInput('整理资料 #重要')
  assert.equal(parsed.kind, 'create')
  assert.equal(parsed.kind === 'create' ? parsed.title : '', '整理资料')
  assert.deepEqual(parseQuickInput('明天 #重要'), {
    kind: 'create',
    title: '',
    tags: ['重要'],
    dueWord: '明天',
  })
})

test('tag command parses number lists and combined built-in tag names', () => {
  assert.deepEqual(parseQuickInput('任务801、802，添加tag紧急重要'), {
    kind: 'tags',
    numbers: [801, 802],
    mode: 'add',
    tags: ['紧急', '重要'],
  })
  assert.deepEqual(parseQuickInput('给任务801 和 #805 加上标签 待复盘、设计'), {
    kind: 'tags',
    numbers: [801, 805],
    mode: 'add',
    tags: ['待复盘', '设计'],
  })
  assert.deepEqual(parseQuickInput('任务803，移除标签紧急'), {
    kind: 'tags',
    numbers: [803],
    mode: 'remove',
    tags: ['紧急'],
  })
  assert.deepEqual(splitTagNames('紧急不重要重要'), ['紧急', '不重要', '重要'])
})

test('reorder, search, status, delete and due commands are recognised', () => {
  assert.deepEqual(parseQuickInput('任务803移到801前面'), {
    kind: 'reorder',
    number: 803,
    anchor: 801,
    position: 'before',
  })
  assert.deepEqual(parseQuickInput('把任务803放到801后面'), {
    kind: 'reorder',
    number: 803,
    anchor: 801,
    position: 'after',
  })
  assert.deepEqual(parseQuickInput('查找803'), { kind: 'search', query: '803' })
  assert.deepEqual(parseQuickInput('搜索 证书'), { kind: 'search', query: '证书' })
  assert.deepEqual(parseQuickInput('完成任务803'), {
    kind: 'status',
    action: 'done',
    target: '任务803',
  })
  assert.deepEqual(parseQuickInput('开始 803'), { kind: 'status', action: 'doing', target: '803' })
  assert.deepEqual(parseQuickInput('重开803'), { kind: 'status', action: 'todo', target: '803' })
  assert.deepEqual(parseQuickInput('撤回完成 803'), {
    kind: 'status',
    action: 'todo',
    target: '803',
  })
  assert.deepEqual(parseQuickInput('删除任务803'), { kind: 'delete', target: '任务803' })
  assert.deepEqual(parseQuickInput('把任务801推迟到后天'), {
    kind: 'due',
    target: '任务801',
    day: '后天',
  })
})

test('quick commands accept Linear identifiers', () => {
  assert.deepEqual(parseQuickInput('任务DEMO-5、demo-6，添加tag Bug、Feature'), {
    kind: 'tags',
    numbers: ['DEMO-5', 'DEMO-6'],
    mode: 'add',
    tags: ['Bug', 'Feature'],
  })
  assert.deepEqual(parseQuickInput('把任务 DEMO-5 移到 DEMO-6 前面'), {
    kind: 'reorder',
    number: 'DEMO-5',
    anchor: 'DEMO-6',
    position: 'before',
  })
  assert.deepEqual(parseQuickInput('完成任务DEMO-5'), {
    kind: 'status',
    action: 'done',
    target: '任务DEMO-5',
  })
})

test('plain text falls back to task creation', () => {
  assert.deepEqual(parseQuickInput('  预约体检  '), {
    kind: 'create',
    title: '预约体检',
    tags: [],
    dueWord: null,
  })
  assert.deepEqual(parseQuickInput(''), {
    kind: 'create',
    title: '',
    tags: [],
    dueWord: null,
  })
})
