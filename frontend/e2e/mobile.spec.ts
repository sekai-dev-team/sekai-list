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
      issues: [],
      labels: [],
      projects: [],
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
  await page.getByLabel('全部视图', { exact: true }).click({ timeout: 6000 })
  const slots = page.locator('.mobilePicker:visible select')
  await expect(slots).toHaveCount(3)
  const old = await slots.nth(0).inputValue()
  await slots.nth(0).selectOption(await slots.nth(1).inputValue())
  await expect(slots.nth(1)).toHaveValue(old)
})
