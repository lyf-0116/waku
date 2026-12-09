import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { prepareNormalSetup, test } from './utils.js';

const startApp = prepareNormalSetup('prune-skipped-routes');

test.describe('prune keeps routes skipped at build time runnable', () => {
  let port: number;
  let stopApp: () => Promise<void>;
  let fixtureDir: string;

  test.beforeAll(async () => {
    ({ port, stopApp, fixtureDir } = await startApp('PRD'));
  });

  test.afterAll(async () => {
    await stopApp();
  });

  test('a prerendered route is still served directly', async ({ page }) => {
    const response = await page.goto(`http://localhost:${port}/`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  });

  test('a skipped static route renders at runtime', async ({ page }) => {
    const response = await page.goto(`http://localhost:${port}/skipped-static`);
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: 'Skipped Static' }),
    ).toBeVisible();
  });

  test('a skipped dynamic route renders at runtime with its static layout', async ({
    page,
  }) => {
    const response = await page.goto(
      `http://localhost:${port}/skipped-dynamic`,
    );
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: 'Skipped Dynamic', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Skipped Dynamic Layout' }),
    ).toBeVisible();
  });

  test('a skipped route with a query string renders at runtime', async ({
    page,
  }) => {
    const response = await page.goto(
      `http://localhost:${port}/skipped-dynamic?x=1`,
    );
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole('heading', { name: 'Skipped Dynamic', exact: true }),
    ).toBeVisible();
  });

  test('the home page response matches the emitted file', async ({ page }) => {
    const response = await page.goto(`http://localhost:${port}/`);
    const emitted = readFileSync(
      join(fixtureDir, 'dist/public/index.html'),
      'utf8',
    );
    expect(await response?.text()).toBe(emitted);
  });
});
