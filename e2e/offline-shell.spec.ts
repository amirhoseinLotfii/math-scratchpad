import { expect, test } from '@playwright/test';

/**
 * Proves the offline app shell with a real browser: exactly one online visit,
 * then the network is turned off and the page is reloaded. The hashed JS/CSS
 * must load from the service-worker cache, and caches that do not belong to
 * this app must survive activation cleanup.
 */
test('one online visit, then an offline reload loads the shell and unrelated caches survive', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.locator('#math-scratchpad-redux')).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, { timeout: 30_000 });

  const unrelated = await page.evaluate(async () => {
    const cache = await caches.open('unrelated-app-cache-v1');
    await cache.put('/unrelated-entry', new Response('keep'));
    return 'keep';
  });
  expect(unrelated).toBe('keep');

  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration?.unregister();
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    await new Promise(resolve => setTimeout(resolve, 500));
  });

  const afterReactivate = await page.evaluate(async () => {
    const keys = await caches.keys();
    const kept = await (await caches.open('unrelated-app-cache-v1')).match('/unrelated-entry');
    return { keys, unrelatedKept: kept ? await kept.text() : null };
  });
  expect(afterReactivate.unrelatedKept).toBe('keep');
  expect(afterReactivate.keys).toContain('math-scratchpad-shell-v1');

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#math-scratchpad-redux header.app-header')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Math Scratchpad' })).toBeVisible();
});
