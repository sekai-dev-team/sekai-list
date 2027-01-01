import { test, expect } from '@playwright/test'
test('login and edit mobile navigation', async ({ page }) => {
  let running = true
  let failed = false,
    uncertain = false
  const started = Math.floor(Date.now() / 1000) - 3
  const result = { id: 'comment', body: '交付完成', created_at: '2026-01-01T00:00:00Z' }
  const viewer = { id: 'demo', name: 'Demo', workspace_id: 'sandbox' }
  await page.route('**/api/**', (route) => {
    const key = new URL(route.request().url()).pathname.split('/').pop()!
    const data: Record<string, unknown> = {
      login: { viewer, username: 'demo', token: 'fixture', expires_in: 3600 },
      viewer,
      teams: [{ id: 'team', name: 'Team', key: 'DEV' }],
      states: [
        { id: 'review', name: 'Review', type: 'started', color: '#334455' },
        { id: 'todo', name: 'Todo', type: 'unstarted', color: '#aaaaaa' },
      ],
      users: [],
      issues: [
        {
          id: 'demo-issue',
          identifier: 'DEV-1',
          title: 'Fixture issue',
          due_date: null,
          state_id: running ? 'todo' : 'review',
          team_id: 'team',
          labels: [],
          blocked_by_ids: [],
          parent_id: null,
          assignee_id: null,
          project_id: null,
        },
      ],
      comments: failed ? [{ ...result, id: 'cmd', body: '/go 再试' }] : running ? [] : [result, result],
      activity: {
        'demo-issue': {
          agent: 'Demo',
          command: 'cmd',
          retryable: failed && !uncertain,
          uncertain,
          stage: failed ? 'Failed' : running ? 'Running' : 'Completed',
          origin: started,
          receipts: running ? {} : { comment: 21 },
          started,
          ended: running ? null : started + 21,
          percent: 83,
        },
      },
      labels: [],
      projects: [{ id: 'project', name: 'Sandbox', color: null }],
      project: (route.request().postData() ? route.request().postDataJSON() : null) ?? {
        kind: 'none',
        source: '',
        branch: '',
      },
    }
    if (!(key in data)) return route.abort()
    return route.fulfill({
      json: Array.isArray(data[key]) ? { [key]: data[key], has_next_page: false } : data[key],
    })
  })
  await page.goto('/')
  await page.locator('[autocomplete=username]').fill('demo')
  await page.locator('[type=password]').fill('example-only')
  await page.locator('button[type=submit]').click()
  const badge = page.locator('.go-status:visible').first()
  await expect(badge).toContainText('正在执行')
  const initial = await badge.innerText()
  await expect(badge).not.toHaveText(initial, { timeout: 2500 })
  await page.getByText('Fixture issue', { exact: false }).first().click()
  await page.locator('#reply').fill('保留草稿')
  running = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('#thread .bubble')).toHaveText(['交付完成'])
  await expect(page.locator('#reply')).toHaveValue('保留草稿')
  await expect(page.locator('#thread .go-receipt')).toContainText('21 秒')
  await expect(page.locator('dialog [aria-label="状态 Review"]')).toBeVisible()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForTimeout(1100)
  await expect(page.locator('#thread .bubble')).toHaveCount(1)
  failed = true
  await page.locator('#reply').fill('')
  await page.context().setOffline(true)
  await page.context().setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByRole('button', { name: '重试（填入草稿）' }).click()
  await expect(page.locator('#reply')).toHaveValue('/go 再试')
  uncertain = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('#thread .go-status')).toContainText('请勿重复发送')
  await expect(page.getByRole('button', { name: '重试（填入草稿）' })).toHaveCount(0)
  failed = uncertain = false
  await page.locator('#reply').fill('')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.locator('#thread .go-receipt')).toContainText('21 秒')
  await page.locator('dialog [aria-label="关闭"]').first().click()
  await expect(page.locator('.go-status:visible')).toHaveCount(0)
  await page.getByRole('button', { name: '筛选标签', exact: true }).first().click()
  await page.getByRole('button', { name: '关闭筛选', exact: true }).last().click({ timeout: 3000 })
  await page.getByLabel('全部视图', { exact: true }).click({ timeout: 6000 })
  const slots = page.locator('.mobilePicker:visible select')
  await expect(slots).toHaveCount(3)
  const old = await slots.nth(0).inputValue()
  await slots.nth(0).selectOption(await slots.nth(1).inputValue())
  await expect(slots.nth(1)).toHaveValue(old)
  await page.getByRole('button', { name: '关闭', exact: true }).last().click()
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByText('项目设置 · /go 工作目录').click()
  await page.getByLabel('选择绑定项目').selectOption('project')
  await page.getByLabel('目录类型').selectOption('github')
  await page.getByLabel('仓库或目录').fill('https://github.com/demo/example')
  await page.getByLabel('基准分支').fill('dev')
  await page.getByText('保存绑定').click()
  await expect(page.getByText('已保存', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
