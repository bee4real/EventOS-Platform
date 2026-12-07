// End-to-end: an attendee buys paid tickets with M-Pesa (Stage 10) against the LOCAL fake
// Daraja server (e2e/fake-daraja.js); nothing reaches Safaricom. Covers the waiting screen,
// a cancelled prompt with retry, success, and the tickets appearing, with axe-core checks in
// both themes on desktop and phone. Runs against the TEST database only.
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

// A fresh Safaricom-style number per run, so the per-phone prompt limit never interferes.
const phone = (lastDigits) =>
  `07${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}${lastDigits}`;

test('attendee pays for tickets with M-Pesa, retrying after a cancelled prompt', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const title = process.env.E2E_PUBLIC_EVENT_TITLE;

  // Register and open the event.
  await page.goto('/register?next=%2Fevents');
  await page.getByLabel('Full name').fill('Baraka E2E Buyer');
  await page.getByLabel('Email').fill(`e2e.buyer.${randomUUID()}@example.test`);
  await page.getByLabel('Password').fill('a long synthetic pass phrase');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Find your next night out' })).toBeVisible();
  // Find the suite's own event by search (FB-20), so the run does not depend on how many
  // other events the test database holds (the list is paged, D-05).
  await page.getByLabel('Search events').fill(title);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(title) }).click();

  // Open checkout for the paid VIP type.
  const vip = page
    .getByRole('list', { name: 'Ticket types' })
    .getByRole('listitem')
    .filter({ hasText: 'VIP' });
  await vip.getByRole('button', { name: 'Buy with M-Pesa' }).click();
  const dialog = page.getByRole('dialog', { name: 'Buy VIP' });
  await dialog.getByRole('button', { name: 'One more ticket' }).click();
  await expect(dialog.getByText('KES 5,000', { exact: true })).toBeVisible();
  await expectAccessible(page, 'Checkout dialog');

  // First prompt: a number ending 999 makes the fake Daraja report "cancelled".
  await dialog.getByLabel('M-Pesa phone number').fill(phone('999'));
  await dialog.getByRole('button', { name: /Pay KES 5,000 with M-Pesa/ }).click();
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: 'Check your phone' })).toBeVisible();
  await expect(page.getByText(/Held for [45]:\d\d/)).toBeVisible();
  await expectAccessible(page, 'Waiting for M-Pesa');

  await expect(
    page.getByRole('heading', { name: 'The payment was cancelled on the phone.' }),
  ).toBeVisible({
    timeout: 20_000,
  });
  await expectAccessible(page, 'Cancelled payment with retry');

  // Retry with another number: the fake Daraja confirms, the backend verifies with STK Query.
  await page.getByLabel('M-Pesa phone number').fill(phone('149'));
  await page.getByRole('button', { name: 'Send a new M-Pesa prompt' }).click();
  await expect(page.getByRole('heading', { name: 'You’re in!' })).toBeVisible({ timeout: 20_000 });
  await expectAccessible(page, 'Payment confirmed');

  // Two tickets with QR codes are in My tickets.
  await page.getByRole('link', { name: 'View my tickets' }).click();
  const upcoming = page.getByRole('region', { name: 'Upcoming' });
  await expect(upcoming.getByRole('link', { name: new RegExp(`${title}.*VIP`) })).toHaveCount(2);
  await upcoming
    .getByRole('link', { name: new RegExp(`${title}.*VIP`) })
    .first()
    .click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
});
