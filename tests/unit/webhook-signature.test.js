'use strict';

const { sign, verify } = require('../../src/modules/webhooks/signature');

describe('webhook signatures', () => {
  const body = JSON.stringify({ event: 'order.created', data: { id: 1 } });

  test('a signed payload verifies with the same secret', () => {
    const { header } = sign('whsec_test', body);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verify('whsec_test', body, header)).toBe(true);
  });

  test('wrong secret, modified body or malformed header fail', () => {
    const { header } = sign('whsec_test', body);
    expect(verify('whsec_other', body, header)).toBe(false);
    expect(verify('whsec_test', `${body} `, header)).toBe(false);
    expect(verify('whsec_test', body, 'garbage')).toBe(false);
  });

  test('old timestamps are rejected (replay protection)', () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    const { header } = sign('whsec_test', body, old);
    expect(verify('whsec_test', body, header)).toBe(false);
    expect(verify('whsec_test', body, header, { toleranceSeconds: 7200 })).toBe(true);
  });
});
