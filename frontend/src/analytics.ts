import { isClosedStateType, isCompletedStateType, type Issue } from './domain.ts'
import { addDays, todayISO } from './dates.ts'

export const RANGE_OPTIONS = [
  { value: 0, label: '当前未关闭' },
  { value: 1, label: '全部任务' },
  { value: 2, label: '近 7 天完成' },
]

export function sampleIssues(issues: Issue[], range: number): Issue[] {
  if (range === 1) return issues
  if (range === 2) {
    const from = addDays(todayISO(), -6)
    return issues.filter(
      (issue) => isCompletedStateType(issue.stateType) && !!issue.finished && issue.finished >= from,
    )
  }
  return issues.filter((issue) => !isClosedStateType(issue.stateType))
}
