# Memory

Each system keeps its page while another tab is active and while the window is closed, because the page counts and notifies. This is what that costs.

Measured on 2026-12-31 with `npm run build && node scripts/memory.ts`, on a Mac with Apple silicon, macOS 26.6 and Electron 45.8.3. Each number is the sum over all processes of the app in megabytes, ten seconds after the last change. The two numbers are the lowest and the highest of three runs.

| | One system | Five systems | Each further system |
|---|---|---|---|
| With the window | 399 to 411 | 702 to 838 | 73 to 107 |
| Without the window | 285 to 336 | 560 to 650 | 69 to 88 |

With five systems and the window, their pages and the app's own page hold two thirds of it. The rest is the main process, the graphics process and the network process.

What the numbers do not say:

- The systems are stand-ins from `test/stand-in/`, and their page is a few lines. The page of a real portal is an application of its own and holds more. So this is what the app adds, and the least that a system can cost. A real portal has not been measured yet.
- Memory that processes share, such as Chromium's own code, is counted in each of them. The app holds less than the sum.
- They depend on what else the computer does. It was busy, and moves memory that is not in use out of the way. They are different on other operating systems too: one run in a Linux container gave 586 and 1022 with the window, and 457 and 886 without it.

A closed window gives back the app's own page and what was drawn. No tab is put to sleep, because a page that sleeps cannot notify.
