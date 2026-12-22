# gulaam-demo-target

Fixture data for Gulaam's `npm run demo`. **A reproducibility aid, not the 6-hour run.**

It is a tiny TypeScript + Vitest package whose modules are deliberately under-tested: every module has a
test, but each test leaves branches, edge cases and error paths unexercised. `npm run demo` copies this
directory into `runs/demo/target` (a throwaway git repository), then runs Gulaam's real pipeline against the
copy in `RUN_MODE=local`: real headless Tirion, real Vitest, real Stryker, local branches and commits only. No
push, no pull request and no SonarQube analysis.

Install its dependencies once before the first demo:

```bash
cd fixtures/demo-target && npm install
```

The demo never edits this directory.
