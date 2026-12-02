import { expect, test } from '@playwright/test';
import {
  createAnonymousClient,
  extractId,
  findCheongjuVenue,
} from '../helpers/api';
import { TEST_IDS } from '../helpers/constants';
import {
  assertElementHorizontallyScrollableOrFits,
  assertNoPageHorizontalOverflow,
  selectMapRegion,
  toggleAvailabilityView,
} from '../helpers/ui';

test.describe('Tier 1 — F-07 Mobile Availability Timeline & Calendar Responsive View', () => {
  test('T1-F07-06: Mobile 390x844 toggles horizontally scrollable Timeline and Calendar with zero page overflow', async ({
    page,
  }) => {
    const client = await createAnonymousClient();
    try {
      const cheongju = await findCheongjuVenue(client);
      const cheongjuId = extractId(cheongju);

      await page.goto('/');
      await selectMapRegion(page, 'CHUNGCHEONG');

      const card = page.getByTestId(TEST_IDS.venueCard(cheongjuId));
      await expect(card).toBeVisible();
      await card.click();

      await toggleAvailabilityView(page, 'timeline');
      const timelineMetrics = await assertElementHorizontallyScrollableOrFits(
        page,
        TEST_IDS.availabilityTimeline,
      );
      expect(timelineMetrics.scrollWidth).toBeGreaterThanOrEqual(
        timelineMetrics.clientWidth,
      );
      await assertNoPageHorizontalOverflow(page);

      await toggleAvailabilityView(page, 'calendar');
      await expect(page.getByTestId(TEST_IDS.availabilityCalendar)).toBeVisible();
      await assertNoPageHorizontalOverflow(page);
    } finally {
      await client.dispose();
    }
  });
});
