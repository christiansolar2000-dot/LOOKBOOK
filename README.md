# Moody

A private visual archive for one person. This repository holds only the app. No photo, name, tag or key belongs here: they live in a
private repository, and the app opens them with a key saved on each device.

## Files

- `index.html` The screens and their styling.
- `engine-2.9.js` Everything without a screen: loading, saving, merging, importing, tagging, search, and what comes first. It loads before
  the rest. Its name carries the version, so a phone never mixes an old engine with new screens. A new release gets a new name.
- `sw.js` Fetches private photos with the key on the device and keeps a copy there.
- `tests/` The checks, a stand-in for GitHub, and a made-up library.

There is no build step. What is on `main` is what GitHub Pages serves.

## Checks

    node tests/checks.js            Chrome and Safari's engine
    node tests/checks.js chrome     one of them
    node tests/checks.js both heart only the checks with "heart" in their name
    node tests/random.js            saving alone, 300 random runs with lost connections and closed tabs, in seconds

They need Playwright with Chrome, and WebKitGTK's driver with Xvfb for Safari's engine. Nothing here talks to the real library.

## Rules

- Changes go on a branch with a pull request, and merge only after the owner says yes.
- The rules for tags and colors are also in the import job of the private repository. Change both together.
