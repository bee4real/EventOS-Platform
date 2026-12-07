// End-to-end: organiser analytics (Stage 12; FR-11, FR-13, TC-05, D3, D8, DEF-07). The
// organiser opens the Ongoing synthetic event's analytics; a gate staff member checks a
// ticket in through the API, and the dashboard must show it within 5 seconds (NFR: dashboard
// updated within 5 s of a scan). axe-core runs in both themes; the printed report and phone
// layout are checked too. Runs against the TEST database only (see playwright.config.js).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const DASHBOARD_TARGET_MS = 5000;

async function expectAccessible(page, label) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    // Let theme colour transitions finish so contrast is measured on final colours.
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
    );
    const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      `${label} (${theme} theme)`,
    ).toEqual([]);
  }
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
}

async function expectNoSidewaysScroll(page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

// Gate staff check a ticket in through the real API, from their own browser context.
async function checkInThroughApi(browser, baseURL, eventId, { email, password, token }) {
  const context = await browser.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
  try {
    const api = context.request;
    const { csrfToken } = await (await api.get('/api/auth/session')).json();
    const login = await api.post('/api/auth/login', {
      headers: { 'X-CSRF-Token': csrfToken },
      data: { email, password },
    });
    expect(login.ok()).toBe(true);
    const scan = await api.post(`/api/gate/events/${eventId}/scans`, {
      headers: { 'X-CSRF-Token': (await login.json()).csrfToken },
      data: { token, entranceLabel: 'North gate' },
    });
    expect(scan.ok()).toBe(true);
    expect((await scan.json()).scan.result).toBe('accepted');
  } finally {
    await context.close();
  }
}

test('organiser sees live attendance update within 5 seconds and can print the report', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  const event = JSON.parse(process.env.E2E_ANALYTICS_EVENT);
  const staff = JSON.parse(process.env.E2E_ANALYTICS_STAFF)[testInfo.project.name];

  await page.goto('/login');
  await page.getByLabel('Email').fill(process.env.E2E_ORGANISER_EMAIL);
  await page.getByLabel('Password').fill(process.env.E2E_ORGANISER_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/organiser\/events$/);

  // Overview: reached from the main navigation; synthetic events are labelled.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Analytics' })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Synthetic test events' })).toBeVisible();
  await expectAccessible(page, 'Analytics overview');
  await expectNoSidewaysScroll(page);

  // The live event's analytics.
  await page.getByRole('link', { name: event.title }).click();
  await expect(page.getByRole('heading', { level: 1, name: event.title })).toBeVisible();
  await expect(
    page.getByText('Updates every few seconds while the event is live.', { exact: false }),
  ).toBeVisible();
  // The summary figures (the FB-10 report header, also a list of details, comes first).
  const checkedIn = page
    .locator('dl', { has: page.locator('dt:has-text("Checked in")') })
    .first()
    .locator('dt:has-text("Checked in") + dd > span')
    .first();
  const before = Number(await checkedIn.textContent());

  // TC-05: a check-in at the gate appears on the dashboard within 5 seconds.
  await checkInThroughApi(browser, baseURL, event.id, staff);
  const scannedAt = Date.now();
  await expect(checkedIn).toHaveText(String(before + 1), { timeout: DASHBOARD_TARGET_MS });
  const elapsed = Date.now() - scannedAt;
  testInfo.annotations.push({ type: 'TC-05 dashboard update (ms)', description: String(elapsed) });
  expect(elapsed).toBeLessThanOrEqual(DASHBOARD_TARGET_MS);

  const arrivals = page.getByRole('region', { name: 'Arrivals' });
  await expect(arrivals.getByRole('table', { name: 'Check-ins by interval' })).toBeVisible();
  await expect(
    page
      .getByRole('table', { name: 'Check-ins by entrance' })
      .getByRole('rowheader', { name: 'North gate' }),
  ).toBeVisible();
  // Charts (Recharts, lazily loaded) draw real bars, each chart summarised in text.
  const arrivalsChart = page.getByRole('img', { name: /check-ins per interval/ });
  const entranceChart = page.getByRole('img', { name: /check-ins by entrance: .*North gate/ });
  await expect(arrivalsChart.locator('.recharts-bar-rectangle path').first()).toBeVisible();
  await expect(entranceChart.locator('.recharts-bar-rectangle path').first()).toBeVisible();
  // Bars use the chart-safe accent in light mode (DS-03a: #5A750F, not the #83AA16 fill).
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
  });
  // Polled: bars grow once on first draw (FB-26), and a bar caught mid-redraw has no fill yet.
  await expect
    .poll(() =>
      arrivalsChart
        .locator('.recharts-bar-rectangle path')
        .first()
        .evaluate((el) => getComputedStyle(el).fill),
    )
    .toBe('rgb(90, 117, 15)');
  await expectAccessible(page, 'Event analytics');
  await expectNoSidewaysScroll(page);

  // D3: printable from the browser, in the light palette, without the app's menus.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Print report' })).toBeHidden();
  expect(await page.evaluate(() => getComputedStyle(document.body).color)).toBe('rgb(16, 32, 51)');
  await page.emulateMedia({ media: 'screen' });
});
