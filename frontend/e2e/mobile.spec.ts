import { test, expect } from '@playwright/test'
test('login and edit mobile navigation', async ({ page }) => {
  const viewer = { id: 'demo', name: 'Demo', workspace_id: 'sandbox' }
  await page.route('**/api/**', (route) => {
    const key = new URL(route.request().url()).pathname.split('/').pop()!
    const data: Record<string, unknown> = {
      login: { viewer, username: 'demo', token: 'fixture', expires_in: 3600 },
      viewer,
      teams: [{ id: 'team', name: 'Team', key: 'DEV' }],
      states: [{ id: 'todo', name: 'Todo', type: 'unstarted', color: '#aaaaaa' }],
      users: [],
      issues: [
        {
          id: 'demo-issue',
          identifier: 'DEV-1',
          title: 'Fixture issue',
          state_id: 'todo',
          team_id: 'team',
          labels: [],
          blocked_by_ids: [],
          parent_id: null,
          assignee_id: null,
          project_id: null,
        },
      ],
      comments: [],
      activity: {
        'demo-issue': { agent: 'Demo', phase: 'In Review', started: 100, ended: 121, percent: 83 },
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
  await expect(page.locator('.go-status:visible').first()).toContainText('21 秒')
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
