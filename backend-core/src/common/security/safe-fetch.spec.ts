import {
  assertAllowedUrl,
  buildSafeFetchRules,
  IMAGE_CONTENT_TYPES,
  isPrivateAddress,
  safeFetchBytes,
  SafeFetchError,
} from './safe-fetch.js';

const SUPABASE_URL = 'https://abc123.supabase.co';
const rules = buildSafeFetchRules(SUPABASE_URL, 'cdn.example.com');
const GOOD_URL = `${SUPABASE_URL}/storage/v1/object/public/story-images/user-1/p1.png`;

function okResponse(
  body: Uint8Array,
  contentType: string,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': contentType, ...extraHeaders },
  });
}

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toBeInstanceOf(SafeFetchError);
  await expect(p).rejects.toMatchObject({ code });
}

describe('safe-fetch: address classification', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '64:ff9b::a9fe:a9fe',
    'not-an-ip',
  ])('treats %s as private/unsafe', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(['8.8.8.8', '104.18.1.1', '2606:4700::6810:1', '::ffff:8.8.8.8'])(
    'treats %s as public',
    (ip) => {
      expect(isPrivateAddress(ip)).toBe(false);
    },
  );
});

describe('safe-fetch: URL allowlist', () => {
  it('accepts Supabase storage object URLs', () => {
    expect(assertAllowedUrl(GOOD_URL, rules).hostname).toBe(
      'abc123.supabase.co',
    );
    expect(() =>
      assertAllowedUrl(
        `${SUPABASE_URL}/storage/v1/object/sign/story-pdfs/u/s.pdf?token=x`,
        rules,
      ),
    ).not.toThrow();
  });

  it.each([
    [
      'http://abc123.supabase.co/storage/v1/object/public/a.png',
      'scheme_not_allowed',
    ],
    ['file:///etc/passwd', 'scheme_not_allowed'],
    ['https://169.254.169.254/latest/meta-data/', 'ip_literal_not_allowed'],
    ['https://[::1]/x.png', 'ip_literal_not_allowed'],
    [
      'https://user:pw@abc123.supabase.co/storage/v1/object/public/a.png',
      'credentials_not_allowed',
    ],
    [
      'https://abc123.supabase.co:8443/storage/v1/object/public/a.png',
      'port_not_allowed',
    ],
    ['https://evil.example.com/a.png', 'host_not_allowed'],
    [
      'https://abc123.supabase.co.evil.com/storage/v1/object/public/a.png',
      'host_not_allowed',
    ],
    ['https://abc123.supabase.co/rest/v1/profiles', 'path_not_allowed'],
    ['https://abc123.supabase.co/auth/v1/admin/users', 'path_not_allowed'],
    ['not a url', 'invalid_url'],
  ])('rejects %s (%s)', (url, code) => {
    expect(() => assertAllowedUrl(url, rules)).toThrow(
      expect.objectContaining({ code }),
    );
  });

  it('allows configured extra hosts on any path', () => {
    expect(() =>
      assertAllowedUrl('https://cdn.example.com/any/path.png', rules),
    ).not.toThrow();
  });

  it('has no rules when SUPABASE_URL is missing or not https', () => {
    expect(buildSafeFetchRules(undefined, '')).toEqual([]);
    expect(buildSafeFetchRules('http://localhost:54321', '')).toEqual([]);
    expect(buildSafeFetchRules('story-pdfs', '127.0.0.1')).toEqual([]);
  });
});

describe('safe-fetch: network guards', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it('downloads an allowed image', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(okResponse(png, 'image/png'));
    const res = await safeFetchBytes(GOOD_URL, {
      rules,
      allowedContentTypes: IMAGE_CONTENT_TYPES,
      maxBytes: 1024,
      fetchImpl: fetchImpl,
      resolveHost: () => Promise.resolve(['104.18.1.1']),
    });
    expect(res.contentType).toBe('image/png');
    expect(new Uint8Array(res.bytes)).toEqual(png);
    expect(fetchImpl).toHaveBeenCalledWith(
      GOOD_URL,
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('rejects an allowed host that resolves to a private address (DNS rebinding)', async () => {
    const fetchImpl = jest.fn();
    await expectCode(
      safeFetchBytes(GOOD_URL, {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: fetchImpl,
        resolveHost: () => Promise.resolve(['104.18.1.1', '169.254.169.254']),
      }),
      'private_address',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never follows redirects', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/' },
      }),
    );
    await expectCode(
      safeFetchBytes(GOOD_URL, {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: fetchImpl,
        resolveHost: () => Promise.resolve(['104.18.1.1']),
      }),
      'redirect_blocked',
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('rejects unexpected content types', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(okResponse(png, 'text/html'));
    await expectCode(
      safeFetchBytes(GOOD_URL, {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: fetchImpl,
        resolveHost: () => Promise.resolve(['104.18.1.1']),
      }),
      'content_type_not_allowed',
    );
  });

  it('enforces the byte cap on declared and streamed sizes', async () => {
    const big = new Uint8Array(2048);
    const declared = jest
      .fn()
      .mockResolvedValue(
        okResponse(big, 'image/png', { 'content-length': '2048' }),
      );
    await expectCode(
      safeFetchBytes(GOOD_URL, {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: declared,
        resolveHost: () => Promise.resolve(['104.18.1.1']),
      }),
      'too_large',
    );

    const streamed = jest.fn().mockResolvedValue(okResponse(big, 'image/png'));
    await expectCode(
      safeFetchBytes(GOOD_URL, {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: streamed,
        resolveHost: () => Promise.resolve(['104.18.1.1']),
      }),
      'too_large',
    );
  });

  it('does not touch the network for a disallowed URL', async () => {
    const fetchImpl = jest.fn();
    const resolveHost = jest.fn();
    await expectCode(
      safeFetchBytes('https://169.254.169.254/latest/meta-data/iam', {
        rules,
        allowedContentTypes: IMAGE_CONTENT_TYPES,
        maxBytes: 1024,
        fetchImpl: fetchImpl,
        resolveHost,
      }),
      'ip_literal_not_allowed',
    );
    expect(resolveHost).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
