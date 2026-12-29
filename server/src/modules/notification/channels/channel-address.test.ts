import { parseChannelAddress } from './channel-address';

const problem = (value: unknown) => {
  try {
    parseChannelAddress(value, 'url');
    return null;
  } catch (error) {
    return (error as { errorCode: string }).errorCode;
  }
};

describe('parseChannelAddress', () => {
  it.each(['https://hooks.example.com/a?key=1', 'http://192.168.1.4:8080', 'http://ntfy.lan/', 'http://localhost:9000'])('takes %s', (value) => {
    expect(problem(value)).toBeNull();
  });

  it.each([
    '',
    '   ',
    undefined,
    'not an address',
    'ftp://example.com',
    'file:///etc/passwd',
    'https://user:pass@example.com',
    `https://example.com/${'a'.repeat(3000)}`,
  ])('refuses %s', (value) => {
    expect(problem(value)).toBe('CHANNEL_INVALID');
  });

  it.each(['http://169.254.169.254/', 'http://2852039166/', 'http://0xa9.0xfe.0xa9.0xfe/', 'http://[fe80::1]/', 'http://[::ffff:169.254.169.254]/'])(
    'refuses the link-local address %s, however it is written',
    (value) => {
      expect(problem(value)).toBe('ADDRESS_NOT_ALLOWED');
    },
  );
});
