#!/usr/bin/env node
// A hook that never answers in time, to observe how the CLI treats a hook timeout.
setTimeout(() => process.exit(0), 30_000);
