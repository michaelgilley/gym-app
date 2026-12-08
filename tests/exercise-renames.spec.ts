import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';

/**
 * Renamed exercises keep their history. Workouts are keyed by the
 * `data-exercise` string, so the app moves records logged under an old
 * name to the new name on boot and after an import.
 *   - Barbell back squat -> Hack squat (Day B)
 *   - Dumbbell curl -> Concentration curl (Day C)
 */

type Rec = { id: string; date: string; exercise: string; weight: number | null };

async function allRecords(page: Page): Promise<Rec[]> {
  return page.evaluate(
    () =>
      new Promise<Rec[]>((resolve, reject) => {
        const req = indexedDB.open('GymTrackerDB');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const get = db.transaction(['workouts'], 'readonly').objectStore('workouts').getAll();
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            resolve((get.result as Rec[]).sort((a, b) => a.id.localeCompare(b.id)));
          };
        };
      })
  );
}

async function reload(page: Page) {
  await page.reload();
  await page.waitForSelector('.day-indicator.gym.selected', { timeout: 5000 });
}

test.describe('Exercise renames', () => {
  test('Day B and Day C inputs use the new exercise keys', async ({ freshPage }) => {
    await expect(freshPage.locator('.tab-content[data-day="B"] input[data-exercise="Hack squat"]')).toHaveCount(1);
    await expect(freshPage.locator('.tab-content[data-day="C"] input[data-exercise="Concentration curl"]')).toHaveCount(1);
    await expect(freshPage.locator('input[data-exercise="Barbell back squat"]')).toHaveCount(0);
    await expect(freshPage.locator('input[data-exercise="Dumbbell curl"]')).toHaveCount(0);
  });

  test('history logged under the old names moves to the new names on boot', async ({ freshPage }) => {
    await freshPage.evaluate(async () => {
      const sw = (window as any).saveWeight;
      await sw('2026-06-02', 'Barbell back squat', 215);
      await sw('2026-06-09', 'Barbell back squat', 225);
      await sw('2026-06-03', 'Dumbbell curl', 30);
      await sw('2026-06-09', 'Leg curl machine', 40);
    });

    await reload(freshPage);

    const recs = await allRecords(freshPage);
    expect(recs.map((r) => [r.id, r.exercise, r.weight])).toEqual([
      ['2026-06-02_Hack squat', 'Hack squat', 215],
      ['2026-06-03_Concentration curl', 'Concentration curl', 30],
      ['2026-06-09_Hack squat', 'Hack squat', 225],
      ['2026-06-09_Leg curl machine', 'Leg curl machine', 40],
    ]);

    // The Progress card reads the migrated history.
    const row = freshPage.locator('.progress-row[data-exercise="Hack squat"]');
    await expect(row.locator('.progress-row__top')).toContainText('225');
  });

  test('an entry already saved under the new name wins over the old one on the same date', async ({ freshPage }) => {
    await freshPage.evaluate(async () => {
      const sw = (window as any).saveWeight;
      await sw('2026-06-09', 'Barbell back squat', 225);
      await sw('2026-06-09', 'Hack squat', 235);
    });

    await reload(freshPage);

    const recs = await allRecords(freshPage);
    expect(recs.map((r) => [r.id, r.weight])).toEqual([['2026-06-09_Hack squat', 235]]);
  });

  test('running the migration again changes nothing', async ({ freshPage }) => {
    await freshPage.evaluate(async () => {
      await (window as any).saveWeight('2026-06-02', 'Barbell back squat', 215);
    });
    await reload(freshPage);
    const once = await allRecords(freshPage);

    await reload(freshPage);
    expect(await allRecords(freshPage)).toEqual(once);
  });

  test('importing an old backup lands records under the new names', async ({ freshPage }) => {
    const backup = [
      { id: '2026-05-05_Barbell back squat', date: '2026-05-05', exercise: 'Barbell back squat', weight: 205, timestamp: 1 },
      { id: '2026-05-06_Dumbbell curl', date: '2026-05-06', exercise: 'Dumbbell curl', weight: 25, timestamp: 1 },
    ];
    await freshPage.locator('#importFile').setInputFiles({
      name: 'gym-data.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(freshPage.locator('.toast', { hasText: 'Imported 2 records' })).toBeVisible();

    await expect
      .poll(async () => (await allRecords(freshPage)).map((r) => r.id))
      .toEqual(['2026-05-05_Hack squat', '2026-05-06_Concentration curl']);
  });
});
