// End-to-end: a visitor browses, registers, claims a free ticket and shows its QR code
// (FR-01, FR-06, FR-08, TKT-01), with axe-core checks in both themes on desktop and phone.
// Runs against the TEST database only (see playwright.config.js).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function expectAccessible(page, label) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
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

test('visitor registers, claims a free ticket and shows its QR code', async ({ page }) => {
  test.setTimeout(90_000);
  const title = process.env.E2E_PUBLIC_EVENT_TITLE;

  // FB-20: visitors land on the landing page, then browse without signing in.
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('showing up');
  await expectAccessible(page, 'Landing page');
  await page.getByRole('link', { name: 'Browse events' }).click();
  await expect(page).toHaveURL(/\/events$/);
  await expect(page.getByRole('heading', { name: 'Find your next night out' })).toBeVisible();
  await expectAccessible(page, 'Events listing');
  // Find the suite's own event by search (FB-20), so the run does not depend on how many
  // other events the test database holds (the list is paged, D-05).
  await page.getByLabel('Search events').fill(title);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();

  const tickets = page.getByRole('list', { name: 'Ticket types' });
  await expect(tickets.getByText('Guest list')).toHaveCount(0); // private types are hidden
  const vip = tickets.getByRole('listitem').filter({ hasText: 'VIP' });
  await expect(vip.getByText('KES 2,500')).toBeVisible();
  await expect(vip.getByRole('link', { name: 'Sign in to buy' })).toBeVisible();
  await expectAccessible(page, 'Public event page (signed out)');

  // Sign-in is needed to claim; register instead and come straight back.
  await tickets.getByRole('link', { name: 'Sign in to get a free ticket' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expectAccessible(page, 'Registration page');
  await page.getByLabel('Full name').fill('Achieng E2E Attendee');
  await page.getByLabel('Email').fill(`e2e.attendee.${randomUUID()}@example.test`);
  await page.getByLabel('Password').fill('a long synthetic pass phrase');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();

  // Claim the free ticket.
  await tickets
    .getByRole('listitem')
    .filter({ hasText: 'Community' })
    .getByRole('button', { name: 'Get free ticket' })
    .click();
  await expect(page.getByText('You’re in! Your ticket is ready.')).toBeVisible();
  await expect(page).toHaveURL(/\/tickets\/[0-9a-f-]{36}$/);
  const qr = page.getByRole('img', { name: /QR code/ });
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img) => img.naturalWidth)).toBeGreaterThan(200);
  await expectAccessible(page, 'Ticket with QR code');

  // My tickets lists it, and the event now links to it instead of offering another claim.
  await page.getByRole('link', { name: 'My tickets' }).first().click();
  await expect(page.getByRole('region', { name: 'Upcoming' }).getByText(title)).toBeVisible();
  await expectAccessible(page, 'My tickets');
  await page.goto(`/events?q=${encodeURIComponent(title)}`);
  await page.getByRole('link', { name: new RegExp(title) }).click();
  await expect(
    tickets.getByRole('listitem').filter({ hasText: 'Community' }).getByRole('link', {
      name: 'View your ticket',
    }),
  ).toBeVisible();
});
