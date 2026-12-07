// End-to-end: account recovery (Stage 14 phase 2; OPEN-16; R1–R4). The organiser gives a
// gate-staff member a one-time recovery code; the staff member resets their password on
// /reset and is signed in; their older session is signed out. axe-core runs in both themes.
// TEST database only; all data is synthetic.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const NEW_PASSWORD = 'a brand new synthetic phrase';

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

async function signIn(page, email, password) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('organiser gives a recovery code; the staff member resets and old sessions end', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const staff = JSON.parse(process.env.E2E_RECOVERY_STAFF)[testInfo.project.name];

  // The staff member is signed in somewhere else with their old password.
  const oldContext = await browser.newContext();
  const oldSession = await oldContext.newPage();
  await signIn(oldSession, staff.email, staff.password);
  await expect(oldSession).toHaveURL(/\/gate$/);

  // The organiser makes a recovery code from the event's gate team.
  await signIn(page, process.env.E2E_ORGANISER_EMAIL, process.env.E2E_ORGANISER_PASSWORD);
  await expect(page).toHaveURL(/\/organiser\/events$/);
  await page.goto(`/organiser/events/${staff.eventId}`);
  await page.getByRole('button', { name: /^New recovery code for / }).click();
  const confirm = page.getByRole('dialog', { name: /recovery code\?$/ });
  await expect(confirm).toBeVisible();
  await expectAccessible(page, 'Recovery code confirmation');
  await confirm.getByRole('button', { name: 'Make recovery code' }).click();
  const shown = page.getByRole('dialog', { name: 'Share the recovery code' });
  const code = (await shown.locator('p.font-mono').textContent()).trim();
  expect(code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  await expectAccessible(page, 'Recovery code shown once');
  await shown.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText(code)).toHaveCount(0);

  // The staff member resets on a fresh browser and is signed in.
  const resetContext = await browser.newContext();
  try {
    const reset = await resetContext.newPage();
    await reset.goto('/login');
    await reset.getByRole('link', { name: 'Forgot your password?' }).click();
    await expect(reset.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    await expectAccessible(reset, 'Reset page');
    await reset.getByLabel('Email').fill(staff.email);
    await reset.getByLabel('Recovery code').fill(code.toLowerCase());
    await reset.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
    await reset.getByLabel('Repeat new password').fill(NEW_PASSWORD);
    await reset.getByRole('button', { name: 'Reset and sign in' }).click();
    await expect(reset).toHaveURL(/\/gate$/);

    // The older session was signed out everywhere; the old password no longer works.
    await oldSession.reload();
    await expect(oldSession).toHaveURL(/\/login/);
    await signIn(oldSession, staff.email, staff.password);
    await expect(oldSession.getByRole('alert')).toBeVisible();

    // The code works only once.
    const again = await browser.newContext();
    const retry = await again.newPage();
    await retry.goto('/reset');
    await retry.getByLabel('Email').fill(staff.email);
    await retry.getByLabel('Recovery code').fill(code);
    await retry.getByLabel('New password', { exact: true }).fill('yet another synthetic phrase');
    await retry.getByLabel('Repeat new password').fill('yet another synthetic phrase');
    await retry.getByRole('button', { name: 'Reset and sign in' }).click();
    await expect(retry.getByRole('alert')).toContainText('already used');
    await again.close();
  } finally {
    await resetContext.close();
    await oldContext.close();
  }
});
