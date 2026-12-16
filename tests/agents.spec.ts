import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';

test('visitor-owned evidence works as static downloads without JavaScript or inference', async ({ browser, request }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const modelRequests: string[] = [];
  page.on('request', req => { if (req.url().includes('/api/')) modelRequests.push(req.url()); });
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.goto('/');
  await page.getByRole('link', {name:'Use your own agent', exact:true}).click();
  await expect(page.getByRole('heading', {level:1})).toHaveText('Use your own agent.');
  const contextLink = page.getByRole('link', {name:'the readable context pack', exact:true});
  await expect(contextLink).toHaveAttribute('download', '');
  const downloadWait = page.waitForEvent('download');
  await contextLink.click();
  const download = await downloadWait;
  expect(download.suggestedFilename()).toBe('context.md');
  expect(await download.failure()).toBeNull();
  const manifestResponse = await request.get('/agents/manifest.json');
  expect(manifestResponse.ok()).toBeTruthy();
  const manifest = await manifestResponse.json();
  for (const [file, value] of Object.entries(manifest.files) as [string, {bytes:number;sha256:string}][]) {
    const response = await request.get(`/agents/${file}`);
    expect(response.ok()).toBeTruthy();
    const bytes = await response.body();
    expect(bytes.length).toBe(value.bytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(value.sha256);
  }
  expect(modelRequests).toEqual([]);
  await page.goto('/read/');
  await page.getByRole('link', {name:'Use your own agent', exact:true}).click();
  await expect(page).toHaveURL(/\/agents\/$/);
  await context.close();
});

for (const width of [320, 390, 1440]) {
  test(`agent access remains readable at ${width}px`, async ({page}, testInfo) => {
    await page.setViewportSize({width, height:844});
    await page.goto('/agents/');
    await expect(page.getByRole('heading', {level:1})).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await expect(page.getByRole('link', {name:'the agent skill', exact:true})).toBeVisible();
    await page.screenshot({path:testInfo.outputPath(`agents-${width}.png`), fullPage:true});
    const accessibility = await new AxeBuilder({page}).analyze();
    expect(accessibility.violations).toEqual([]);
  });
}
