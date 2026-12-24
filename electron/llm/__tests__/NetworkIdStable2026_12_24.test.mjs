// The same network keeps its id when only the machine's own IPv6 half changes (2026-12-24).
//
// Provider measurements are kept per network. The id is made from the first
// four groups of an IPv6 address, but "::" was counted as one group, so for
// "fe80::1c2:3ff:fe4d:5e6f" it held part of the half the system renews by
// itself. The same Wi-Fi then became a new network without any measurements.
//
// Platform: `platform` is injected, both branches are run.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { computeNetworkProfile, subnetOf } = await import(pathToFileURL(
  path.resolve(process.cwd(), 'dist-electron/electron/llm/performance/networkProfile.js')).href);

const at = (address, family = address.includes(':') ? 'IPv6' : 'IPv4', mac = '02:00:00:00:00:00') => ({ address, family, mac, internal: false });
const id = (platform, interfaces) => computeNetworkProfile({ platform, readInterfaces: () => interfaces }).id;

for (const [platform, wifi, second] of [['darwin', 'en0', 'awdl0'], ['win32', 'Wi-Fi', 'Local Area Connection* 12']]) {
  describe(platform, () => {
    const home = (own) => ({ [wifi]: [at('192.168.1.42'), at(`fe80::${own}`), at(`2001:db8::${own}`)], [second]: [at(`fe80::${own}`)] });
    test('new own addresses on the same network: same id', () => {
      assert.equal(id(platform, home('1c2:3ff:fe4d:5e6f')), id(platform, home('88aa:71ff:fe02:9b10')));
    });
    test('another tunnel with only a link-local address: same id', () => {
      const one = { ...home('1:2:3:4'), utun0: [at('fe80::a1:b2:c3:d4', 'IPv6', '00:00:00:00:00:00')] };
      assert.equal(id(platform, one), id(platform, { ...one, utun1: [at('fe80::99:88:77:66', 'IPv6', '00:00:00:00:00:00')] }));
    });
    test('another network: another id', () => {
      assert.notEqual(id(platform, { [wifi]: [at('2001:db8::1:2:3:4')] }), id(platform, { [wifi]: [at('2001:db8:0:7::1:2:3')] }));
      assert.notEqual(id(platform, home('1:2:3:4')), id(platform, { ...home('1:2:3:4'), [wifi]: [at('10.0.0.8')] }));
    });
  });
}

test('the short and the long way to write an address give the same network', () => {
  assert.equal(subnetOf('2001:db8::1c2:3ff:fe4d:5e6f', 'IPv6'), subnetOf('2001:db8:0:0:9:8:7:6', 'IPv6'));
  assert.equal(subnetOf('2001:db8:1:2::5', 'IPv6'), '2001:db8:1:2::/64');
  assert.equal(subnetOf('2001:db8:1:2:3:4:5::', 'IPv6'), '2001:db8:1:2::/64');
});
