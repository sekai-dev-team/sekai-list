import type { QuickStatusAction } from './domain.ts'

export type DayWord = '今天' | '明天' | '后天'

export const DAY_WORDS: DayWord[] = ['今天', '明天', '后天']

export type QuickCommand =
  | { kind: 'tags'; numbers: Array<number | string>; mode: 'add' | 'remove'; tags: string[] }
  | { kind: 'reorder'; number: number | string; anchor: number | string; position: 'before' | 'after' }
  | { kind: 'search'; query: string }
  | { kind: 'status'; action: QuickStatusAction; target: string }
  | { kind: 'delete'; target: string }
  | { kind: 'due'; target: string; day: DayWord }
  | { kind: 'create'; title: string; tags: string[]; dueWord: DayWord | null }

/**
 * Split a raw tag clause such as "紧急重要" into individual names. The demo
 * lets people write the combined importance/urgency words without spaces.
 */
export function splitTagNames(raw: string): string[] {
  return raw
    .split(/[\s、,，;；#]+/u)
    .filter(Boolean)
    .flatMap((name) => {
      if (/^(?:不?重要|不?紧急)+$/u.test(name)) {
        return name.match(/不?重要|不?紧急/gu) ?? []
      }
      return [name]
    })
}

function stripEnding(value: string): string {
  return value.replace(/[。！!]+$/u, '').trim()
}

function parseCreate(s: string): QuickCommand {
  let title = s.replace(/^(?:帮我)?(?:添加|新增|创建|记下)(?:一个|一条)?(?:任务)?[：: ]*/u, '').trim()
  const dueMatch = title.match(/今天|明天|后天/u)
  const dueWord = dueMatch ? (dueMatch[0] as DayWord) : null
  if (dueMatch) title = title.replace(dueMatch[0], '')
  const tags: string[] = []
  title = title.replace(/(^|\s)#([^\s#]+)/gu, (_match, gap: string, name: string) => {
    tags.push(name)
    return gap
  })
  title = title.replace(/^[，、：: ]+/u, '').trim()
  return { kind: 'create', title, tags, dueWord }
}

const ISSUE_REF = '(?:[A-Za-z][A-Za-z0-9]*-\\d+|\\d+)'

function parseIssueRef(value: string): number | string {
  return /^\d+$/u.test(value) ? Number(value) : value.toUpperCase()
}

/**
 * Rule-based quick input. It mirrors the V3.5 demo's local command language
 * and uses no network or model calls.
 */
export function parseQuickInput(raw: string): QuickCommand {
  const s = stripEnding(raw)
  if (!s) return parseCreate('')

  const tagMatch = s.match(
    new RegExp(
      `^(?:把|给)?(?:任务)?\\s*#?(${ISSUE_REF}(?:[、,，\\s和]+(?:任务)?\\s*#?${ISSUE_REF})*)[\\s，,、]*(添加|加上|加|移除|去掉|删除)\\s*(?:tag|标签)[\\s：:]*(.*)$`,
      'iu',
    ),
  )
  if (tagMatch) {
    const mode = /^(?:添加|加上|加)/u.test(tagMatch[2]) ? 'add' : 'remove'
    return {
      kind: 'tags',
      numbers: (tagMatch[1].match(new RegExp(ISSUE_REF, 'giu')) ?? []).map(parseIssueRef),
      mode,
      tags: splitTagNames(tagMatch[3]),
    }
  }

  const orderMatch = s.match(
    new RegExp(
      `^(?:把)?(?:任务)?\\s*#?(${ISSUE_REF})\\s*(?:移到|移动到|排到|放到|放在|排在)\\s*(?:任务)?\\s*#?(${ISSUE_REF})\\s*(前|后)(?:面|边)?$`,
      'u',
    ),
  )
  if (orderMatch) {
    return {
      kind: 'reorder',
      number: parseIssueRef(orderMatch[1]),
      anchor: parseIssueRef(orderMatch[2]),
      position: orderMatch[3] === '前' ? 'before' : 'after',
    }
  }

  const found = s.match(/^(?:查找|搜索|查询|查看|找一下)\s*(.*)$/u)
  if (found) return { kind: 'search', query: found[1].trim() }

  const dueMatch = s.match(/^把(.+?)(?:改到|移到|推迟到)\s*(今天|明天|后天)$/u)
  if (dueMatch) {
    return { kind: 'due', target: dueMatch[1].trim(), day: dueMatch[2] as DayWord }
  }

  const changeMatch = s.match(/^(完成|删除|开始|重开|撤回完成)\s*(.+)$/u)
  if (changeMatch) {
    const target = changeMatch[2].trim()
    if (changeMatch[1] === '删除') return { kind: 'delete', target }
    const action = changeMatch[1] === '完成' ? 'done' : changeMatch[1] === '开始' ? 'doing' : 'todo'
    return { kind: 'status', action, target }
  }

  return parseCreate(s)
}
