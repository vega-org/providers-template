const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {minify} = require('terser');
const {createProviderHeader, extractManifestProviders} = require('../provider-build-metadata');

test('stamps the exact manifest ID and version without changing module exports', async () => {
  const entry = {value: 'uhd', version: '2.52'};
  const code = '"use strict"; exports.getStream = function () { return "working"; };';
  for (const payload of [code, (await minify(code)).code]) {
    const result = createProviderHeader(entry) + payload;
    assert.ok(result.startsWith('// @vega-provider uhd\n// @vega-version 2.52\n'));
    const context = {exports: {}};
    vm.runInNewContext(result, context);
    assert.equal(context.exports.getStream(), 'working');
  }
});
test('rejects missing metadata or injected newlines', () => {
  for (const entry of [undefined, {value:'uhd'}, {value:'uhd',version:'2.52\ncode()'}, {value:'uhd\ncode()',version:'2.52'}]) {
    assert.throws(() => createProviderHeader(entry), /manifest/);
  }
});

test('extractManifestProviders unwraps object manifests and skips source metadata entries', () => {
  const fromArray = extractManifestProviders([
    {type: 'source', name: 'My Source', disabled: true},
    {value: 'example', version: '1.0'},
  ]);
  assert.deepEqual(fromArray, [{value: 'example', version: '1.0'}]);

  const fromObject = extractManifestProviders({
    name: 'My Source',
    providers: [{value: 'example', version: '1.0'}],
  });
  assert.deepEqual(fromObject, [{value: 'example', version: '1.0'}]);
});
