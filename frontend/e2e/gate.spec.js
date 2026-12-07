// End-to-end: gate staff check-in with the real scanner library and a fake camera
// (Stage 11; FR-03, FR-08, QR-01 to QR-06, ACC-03, ACC-04, D1, D4). The organiser adds a gate
// staff member; the staff member signs in on their own browser, names the entrance, and the
// camera shows a synthetic test ticket: Admit, then Already used. The organiser then removes
// access and the staff member is signed out. axe-core runs in both themes.
// Runs against the TEST database only (see playwright.config.js).
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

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

async function signIn(page, email, password) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('gate staff admit a ticket once, and lose access when it is removed', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const title = process.env.E2E_GATE_EVENT_TITLE;
  const staff = JSON.parse(process.env.E2E_GATE_STAFF)[testInfo.project.name];

  // The organiser, in a separate browser context, adds the staff member to the event.
  const organiserContext = await browser.newContext();
  const organiser = await organiserContext.newPage();
  await signIn(organiser, process.env.E2E_ORGANISER_EMAIL, process.env.E2E_ORGANISER_PASSWORD);
  await expect(organiser).toHaveURL(/\/organiser\/events$/);
  await organiser.getByRole('link', { name: new RegExp(title) }).click();
  const team = organiser.getByRole('region', { name: 'Gate team' });
  await expect(team.getByText('No one is on the gate team yet.')).toBeVisible();
  await team.getByLabel('Add someone by email').fill(staff.email);
  await team.getByRole('button', { name: 'Add to gate team' }).click();
  await expect(team.getByRole('list', { name: 'Gate team' }).getByText(staff.email)).toBeVisible();
  await expectAccessible(organiser, 'Organiser gate team');

  // The staff member signs in on their own device and lands on their gate home.
  await signIn(page, staff.email, staff.password);
  await expect(page).toHaveURL(/\/gate$/);
  await expectAccessible(page, 'Gate home');
  await page.getByRole('link', { name: `Start scanning for ${title}` }).click();
  await page.getByLabel('Entrance name').fill('E2E North gate');
  await expectAccessible(page, 'Entrance step');
  await page.getByRole('button', { name: 'Start scanning' }).click();

  // The fake camera shows this project's ticket: the real library decodes it.
  const result = page.getByRole('region', { name: 'Scan result' });
  await expect(result.getByRole('status')).toContainText('Admit', { timeout: 20_000 });
  await expect(result).toContainText('Early bird');
  await expectAccessible(page, 'Admit result');

  // The same ticket again (still in front of the camera after the cooldown): Already used.
  await result.getByRole('button', { name: 'Scan next' }).click();
  await expect(result.getByRole('alert')).toContainText('Already used', { timeout: 20_000 });
  await expect(result).toContainText('E2E North gate');
  await expectAccessible(page, 'Already used result');
  await expect(
    page.getByRole('region', { name: 'Recent scans' }).getByRole('listitem'),
  ).toHaveCount(2);

  // The organiser removes access: every session of the staff member ends (D1).
  await organiser.reload();
  await team.getByRole('button', { name: /^Remove access for/ }).click();
  const confirm = organiser.getByRole('dialog');
  await expect(confirm).toContainText('signed out of EventOS on every device');
  await confirm.getByRole('button', { name: 'Remove access' }).click();
  await expect(team.getByText('No one is on the gate team yet.')).toBeVisible();
  // Kept in the history (the projects share the event, so count earlier runs too).
  await team.getByText(/^Past access \(\d+\)$/).click();
  await expect(team.getByText(staff.email)).toBeVisible();

  // The next scan finds the session gone: back to sign-in, with the camera released.
  await result.getByRole('button', { name: 'Scan next' }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 20_000 });
  await expect(page.locator('video')).toHaveCount(0);
  await organiserContext.close();
});
