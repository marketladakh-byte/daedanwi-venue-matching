import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import { expect, type Locator, type Page } from '@playwright/test';
import {
  DESKTOP_VIEWPORT,
  MOBILE_VIEWPORT,
  TEST_IDS,
  type RegionCode,
  type TimeSlot,
} from './constants';

/**
 * Opaque-box Playwright Page helpers strictly bound to
 * PROJECT.md § Interface Contracts § 3 data-testid conventions.
 */

export { DESKTOP_VIEWPORT, MOBILE_VIEWPORT };

export type NavTarget =
  | 'explore'
  | 'tour-planner'
  | 'bookings'
  | 'planner-analytics'
  | 'partner'
  | 'admin'
  | 'notifications';

export type DemoLoginButtonRole =
  | 'planner1'
  | 'planner2'
  | 'partner1'
  | 'partner2'
  | 'admin';

const NAV_TEST_ID_MAP: Readonly<Record<NavTarget, string>> = {
  explore: TEST_IDS.navExplore,
  'tour-planner': TEST_IDS.navTourPlanner,
  bookings: TEST_IDS.navBookings,
  'planner-analytics': TEST_IDS.navPlannerAnalytics,
  partner: TEST_IDS.navPartner,
  admin: TEST_IDS.navAdmin,
  notifications: TEST_IDS.navNotifications,
};

export async function loginViaUi(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await page.goto('/login');
  await expect(page.getByTestId(TEST_IDS.loginEmail)).toBeVisible();
  await page.getByTestId(TEST_IDS.loginEmail).fill(email);
  await page.getByTestId(TEST_IDS.loginPassword).fill(password);
  await page.getByTestId(TEST_IDS.loginSubmit).click();
  await expect(page.getByTestId(TEST_IDS.navLogout)).toBeVisible();
}

export async function loginViaDemoButton(
  page: Page,
  role: DemoLoginButtonRole,
): Promise<void> {
  await page.goto('/login');
  const btn = page.getByTestId(TEST_IDS.demoLogin(role));
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(page.getByTestId(TEST_IDS.navLogout)).toBeVisible();
}

export async function logoutViaUi(page: Page): Promise<void> {
  const logoutBtn = page.getByTestId(TEST_IDS.navLogout);
  await expect(logoutBtn).toBeVisible();
  await logoutBtn.click();
  await expect(
    page
      .getByTestId(TEST_IDS.navLogin)
      .or(page.getByTestId(TEST_IDS.loginEmail)),
  ).toBeVisible();
}

export async function navigateTo(
  page: Page,
  target: NavTarget,
): Promise<void> {
  const navTestId = NAV_TEST_ID_MAP[target];
  const navEl = page.getByTestId(navTestId).first();
  if (!(await navEl.isVisible())) {
    // Support mobile menu drawer button via standard accessible role if collapsed
    const menuBtn = page.getByRole('button', { name: /메뉴|menu|navigation/i }).first();
    if (await menuBtn.isVisible().catch(() => false)) {
      await menuBtn.click();
    }
  }
  await expect(navEl).toBeVisible();
  await navEl.click();
}

export async function selectMapRegion(
  page: Page,
  regionCode: RegionCode,
): Promise<void> {
  await expect(page.getByTestId(TEST_IDS.koreaRegionMap)).toBeVisible();
  const regionEl = page.getByTestId(TEST_IDS.mapRegion(regionCode));
  await expect(regionEl).toBeVisible();
  await regionEl.click();
}

export async function toggleAvailabilityView(
  page: Page,
  mode: 'calendar' | 'timeline',
): Promise<void> {
  const toggleId =
    mode === 'calendar'
      ? TEST_IDS.viewToggleCalendar
      : TEST_IDS.viewToggleTimeline;
  const containerId =
    mode === 'calendar'
      ? TEST_IDS.availabilityCalendar
      : TEST_IDS.availabilityTimeline;

  await expect(page.getByTestId(toggleId)).toBeVisible();
  await page.getByTestId(toggleId).click();
  await expect(page.getByTestId(containerId)).toBeVisible();
}

export function getSlotCell(
  page: Page,
  date: string,
  slot: TimeSlot,
): Locator {
  return page.getByTestId(TEST_IDS.slotCell(date, slot));
}

export async function assertNoPageHorizontalOverflow(
  page: Page,
  tolerancePx = 2,
): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Expected no page horizontal overflow (scrollWidth=${metrics.scrollWidth} <= innerWidth=${metrics.innerWidth} + ${tolerancePx})`,
  ).toBeLessThanOrEqual(metrics.innerWidth + tolerancePx);
}

export async function assertElementHorizontallyScrollableOrFits(
  page: Page,
  testId: string,
): Promise<{ scrollWidth: number; clientWidth: number; overflowX: string }> {
  const el = page.getByTestId(testId);
  await expect(el).toBeVisible();

  const box = await el.boundingBox();
  expect(box, `Element "${testId}" must have a visible bounding box`).not.toBeNull();
  expect(box!.width).toBeGreaterThan(0);
  expect(box!.height).toBeGreaterThan(0);

  const metrics = await el.evaluate((node) => {
    const style = window.getComputedStyle(node);
    return {
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      overflowX: style.overflowX,
    };
  });

  expect(metrics.scrollWidth).toBeGreaterThanOrEqual(metrics.clientWidth);
  if (metrics.scrollWidth > metrics.clientWidth) {
    expect(['auto', 'scroll', 'overlay']).toContain(metrics.overflowX);
  }

  return metrics;
}

export async function captureDownloadBuffer(
  page: Page,
  triggerTestId: string,
): Promise<{ filename: string; buffer: Buffer }> {
  const trigger = page.getByTestId(triggerTestId);
  await expect(trigger).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    trigger.click(),
  ]);

  const filename = download.suggestedFilename();
  const downloadPath = await download.path();
  if (downloadPath) {
    const buffer = await fs.readFile(downloadPath);
    return { filename, buffer };
  }

  const stream = await download.createReadStream();
  if (!stream) {
    throw new Error(
      `Failed to read downloaded file stream for trigger "${triggerTestId}"`,
    );
  }

  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return { filename, buffer: Buffer.concat(chunks) };
}
