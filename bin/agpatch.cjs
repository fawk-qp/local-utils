#!/usr/bin/env node
'use strict';

const { run } = require('../lib/cli.cjs');

run(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (err) => {
    console.error(`agpatch-clean: unexpected error: ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  },
);
