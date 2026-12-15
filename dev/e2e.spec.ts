import { expect, test } from '@playwright/test'

// this is an example Playwright e2e test
test('should render admin panel SSO and logo', async ({ page }) => {
  await page.goto('/admin')

  // verify Firebase BeforeLogin SSO button is rendered on login screen
  await expect(page.getByRole('button', { name: /Sign in with Google/i })).toBeVisible()

  // login
  await page.fill('#field-email', 'dev@payloadcms.com')
  await page.fill('#field-password', 'test')
  await page.click('.form-submit button')

  // should show dashboard
  await expect(page).toHaveTitle(/Dashboard/)
  await expect(page.locator('.graphic-icon')).toBeVisible()
})
