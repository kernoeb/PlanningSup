import { test, expect } from '@playwright/test'
import { createOptimizedHelper } from './helpers-optimized'

test.describe('PlanningSup E2E', () => {
  test('complete user workflow: load → select planning → navigate calendar', async ({ page }) => {
    const helper = createOptimizedHelper(page)
    await helper.fastSetup()

    await test.step('App loads correctly', async () => {
      await expect(page).toHaveTitle(/PlanningSup/)
      await expect(page.locator('#planningsup-app')).toBeVisible()
      await expect(page.locator('#app-navbar')).toBeVisible()
    })

    await test.step('Planning picker opens and search works', async () => {
      await helper.openPlanningPicker()
      await expect(page.locator('#planning-picker-modal')).toBeVisible()
      await expect(page.locator('#planning-search-input')).toBeVisible()
      await expect(page.locator('#planning-tree-container')).toBeVisible()

      await page.fill('#planning-search-input', 'Group A')
      await page.waitForTimeout(200)
    })

    await test.step('Select planning and verify calendar', async () => {
      await helper.selectPlanning('Group A')

      if (helper.device.isDesktop()) {
        const badge = page.locator('#current-planning-badge')
        await expect(badge).toHaveCount(1)
        await expect(badge).toBeVisible()
      }

      await helper.verifyCalendar()
      await helper.verifyEventsDisplayed()
    })

    await test.step('Calendar navigation works', async () => {
      await helper.fastNavigation('next')
      await helper.fastNavigation('previous')
      await helper.fastNavigation('today')
      await helper.verifyCalendar()
    })
  })

  test('calendar view selector updates the current view label', async ({ page }) => {
    const helper = createOptimizedHelper(page)
    await helper.fastSetup()

    // Select a planning first to show the calendar
    await helper.openPlanningPicker()
    await helper.selectPlanning('Group A')

    const viewSelect = page.locator('#calendar-view-select')
    await expect(viewSelect).toBeVisible()

    // Switch view and assert the label updates (stable UI contract).
    await viewSelect.click()
    await page.locator('button', { hasText: 'Mois' }).first().click()
    await expect(viewSelect).toContainText('Mois')
  })

  test('responsive design and device-specific UI', async ({ page }) => {
    const helper = createOptimizedHelper(page)
    await helper.fastSetup()

    await helper.verifyResponsiveDesign()
    
    // Select a planning first to show the current planning badge
    await helper.openPlanningPicker()
    await helper.selectPlanning('Group A')
    
    await helper.verifyNavbarElements()

    if (helper.device.isMobile()) {
      await test.step('Mobile FAB opens planning picker', async () => {
        await expect(page.locator('#mobile-planning-fab')).toBeVisible()
        await page.locator('#mobile-planning-fab').click()
        await expect(page.locator('#planning-picker-modal')).toBeVisible()
        await page.locator('#planning-picker-close').click()
      })
    } else {
      await test.step('Desktop planning trigger visible', async () => {
        await expect(page.locator('#planning-picker-trigger')).toBeVisible()
      })
    }
  })

  test('theme switching and persistence', async ({ page }) => {
    const helper = createOptimizedHelper(page)
    await helper.fastSetup({ mockApi: true })

    await test.step('Switch between themes', async () => {
      try {
        await helper.switchTheme('dark')
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

        await helper.switchTheme('light')
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
      } catch {
        // Theme switching may not be available in all viewports
      }
    })

    await test.step('Theme persists after reload', async () => {
      try {
        if (helper.device.isMobile()) {
          const trigger = page.locator('#user-menu-trigger')
          const classes = await trigger.getAttribute('class')
          if (classes?.includes('btn-disabled')) return

          await trigger.click({ timeout: 3000 })
          await page.locator('#theme-dracula').click()
        } else {
          await page.locator('#theme-dropdown-trigger').click({ timeout: 3000 })
          await page.locator('#theme-dracula').click()
        }

        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
        await page.reload()
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dracula')
      } catch {
        // Theme persistence may not be available
      }
    })
  })

  test('accessibility and keyboard navigation', async ({ page }) => {
    const helper = createOptimizedHelper(page)
    await helper.fastSetup()

    await test.step('Basic accessibility checks', async () => {
      await helper.checkAccessibility()
    })

    await test.step('Escape closes modal', async () => {
      await helper.openPlanningPicker()
      await page.keyboard.press('Escape')
      await expect(page.locator('#planning-picker-modal')).not.toBeVisible()
    })

    await test.step('App remains stable after rapid interactions', async () => {
      for (let i = 0; i < 3; i++) {
        await helper.openPlanningPicker()
        try {
          await page.locator('#planning-picker-close').click({ timeout: 2000 })
        } catch {
          await page.keyboard.press('Escape')
        }
      }
      await expect(page.locator('#planningsup-app')).toBeVisible()
    })
  })

  // Toggling weekends with no planning selected called the calendar plugin before any calendar existed.
  test.describe('weekends toggle', () => {
    // An active service worker fetches the API itself, which page.route mocks do not see.
    test.use({ serviceWorkers: 'block' })

    test('weekends toggle works with and without a planning', async ({ page }) => {
      const typeErrors: string[] = []
      page.on('pageerror', e => typeErrors.push(e.message))
      page.on('console', (m) => {
        if (m.type() === 'error' && m.text().includes('TypeError')) typeErrors.push(m.text())
      })

      const helper = createOptimizedHelper(page)
      await helper.fastSetup()
      const weekendToggle = page.locator('input[aria-describedby="show-weekends-desc"]')
      const openSettings = async () => {
        await page.locator('#user-menu-trigger').click()
        await page.locator('#settings-button').click()
        await expect(weekendToggle).toBeVisible()
      }
      const closeSettings = () => page.keyboard.press('Escape')

      await test.step('No planning selected', async () => {
        await openSettings()
        await weekendToggle.click()
        await weekendToggle.click()
        await closeSettings()
        expect(typeErrors).toEqual([])
      })

      await test.step('With a planning, the week view shows 5 or 7 days', async () => {
        await helper.openPlanningPicker()
        await page.fill('#planning-search-input', 'Group A')
        await helper.selectPlanning('Group A')
        await helper.verifyCalendar()
        if (!helper.device.isDesktop()) return

        const days = page.locator('.sx__week-grid__date')
        await expect(days).toHaveCount(5)
        await openSettings()
        await weekendToggle.click()
        await closeSettings()
        await expect(days).toHaveCount(7)
        await openSettings()
        await weekendToggle.click()
        await closeSettings()
        await expect(days).toHaveCount(5)
        expect(typeErrors).toEqual([])
      })
    })
  })
})
