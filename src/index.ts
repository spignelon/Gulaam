import { isEntryPoint, runMain } from './cli/main.js';

// A thin wrapper: everything testable lives in src/cli/.
if (isEntryPoint(process.argv[1], import.meta.url)) {
  void runMain();
}
