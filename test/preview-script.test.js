'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { supportsSystemCa } = require('../scripts/preview');

test('preview adds the system-CA flag only on Node versions that support it', () => {
  for (const version of ['20.19.0', '22.14.0', '23.8.0']) {
    assert.equal(supportsSystemCa(version), false, `${version} starts without the unsupported flag`);
  }
  for (const version of ['22.15.0', '23.9.0', '24.0.0', '25.1.0']) {
    assert.equal(supportsSystemCa(version), true, `${version} opts into the system certificate store`);
  }
  assert.equal(supportsSystemCa('unknown'), false);
});
