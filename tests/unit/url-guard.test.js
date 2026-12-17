'use strict';

const { assertSafeUrl, isPrivateAddress } = require('../../src/utils/url-guard');

describe('SSRF URL guard', () => {
  test.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.5.4',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ])('%s is private', (ip) => expect(isPrivateAddress(ip)).toBe(true));

  test.each(['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])('%s is public', (ip) =>
    expect(isPrivateAddress(ip)).toBe(false),
  );

  test('rejects private targets, credentials and unsupported protocols', async () => {
    await expect(assertSafeUrl('http://127.0.0.1/hook', { allowPrivate: false })).rejects.toThrow(/private/);
    await expect(assertSafeUrl('http://169.254.169.254/latest/meta-data', { allowPrivate: false })).rejects.toThrow(
      /private/,
    );
    await expect(assertSafeUrl('https://user:pw@example.com', { allowPrivate: false })).rejects.toThrow(/credentials/);
    await expect(assertSafeUrl('ftp://example.com', { allowPrivate: false })).rejects.toThrow(/must use/);
    await expect(assertSafeUrl('not a url')).rejects.toThrow(/Invalid URL/);
  });

  test('accepts a public IP literal', async () => {
    await expect(assertSafeUrl('https://8.8.8.8/hook', { allowPrivate: false })).resolves.toBeInstanceOf(URL);
  });
});
