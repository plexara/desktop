/**
 * Runs in the app before its own code. Playwright reads `performance` in the main process, and when
 * it did that while Node was about to load `fetch`, the page of the app got no answer: in one of 550
 * starts, and in none of 2500 without Playwright.
 */
performance.now();
Response.error();
