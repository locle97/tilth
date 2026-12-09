#!/usr/bin/env node
// A hook that crashes with exit code 1, to observe how the CLI treats a
// hook that fails without explicitly blocking.
process.stderr.write("naive hook crashed\n");
process.exit(1);
