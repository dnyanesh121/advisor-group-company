'use strict';

const { createFast2SmsClient, realTransport, sanitize, FAST2SMS_URL, REQUEST_TIMEOUT_MS } = require('../../src/modules/sms/fast2sms');
const { buildAckMessage } = require('../../src/modules/sms/template');
const { FAKE_SMS_KEY } = require('../fixtures');

const reply = (body, status = 200) => async () => ({ status, json: async () => body });

describe('legacy SMS template (D5)', () => {
  test('is byte-for-byte the legacy text', () => {
    expect(buildAckMessage('Asha')).toBe(
      'Hi Asha, thank you for contacting First Advisors Insurance. Our team will get back to you shortly. For help call 1800-890-9195.',
    );
  });
});

describe('Fast2SMS client', () => {
  test('sends the legacy request format to the legacy URL with a timeout signal', async () => {
    const transport = jest.fn(reply({ return: true, request_id: 'r-1' }));
    const result = await createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport }).send('9876543210', 'hello');
    expect(result).toEqual({ requestId: 'r-1' });
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe(FAST2SMS_URL);
    expect(url).toBe('https://www.fast2sms.com/dev/bulkV2');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ authorization: FAKE_SMS_KEY, 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ route: 'q', message: 'hello', language: 'english', flash: 0, numbers: '9876543210' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(REQUEST_TIMEOUT_MS).toBe(10_000);
  });

  test('long provider request ids are bounded to the column size', async () => {
    const client = createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport: reply({ return: true, request_id: 'x'.repeat(300) }) });
    expect((await client.send('9876543210', 'm')).requestId).toHaveLength(100);
  });

  test('provider rejection, invalid JSON, network error and abort map to reason codes', async () => {
    const send = (transport) => createFast2SmsClient({ apiKey: FAKE_SMS_KEY, transport }).send('9876543210', 'm');
    await expect(send(reply({ return: false, message: 'Invalid' }))).rejects.toMatchObject({ reason: 'provider_error', message: 'Provider rejected: "Invalid"' });
    await expect(send(reply(null))).rejects.toMatchObject({ reason: 'provider_error', message: 'Provider rejected: null' });
    await expect(send(async () => ({ status: 502, json: async () => { throw new SyntaxError('bad'); } }))).rejects.toMatchObject({
      reason: 'provider_error',
      message: 'Invalid provider response (HTTP 502)',
    });
    await expect(send(async () => { throw new Error(`ECONNREFUSED ${FAKE_SMS_KEY}`); })).rejects.toMatchObject({
      reason: 'provider_error',
      message: 'Network error: ECONNREFUSED [REDACTED]',
    });
    await expect(send(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); })).rejects.toMatchObject({ reason: 'timeout' });
    await expect(send(async () => { throw null; })).rejects.toMatchObject({ reason: 'provider_error', message: 'Network error: null' });
  });

  test('the real transport refuses to run in tests, so no test can send a real SMS', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    const fetchSpy = jest.spyOn(global, 'fetch');
    await expect(realTransport(FAST2SMS_URL, {})).rejects.toThrow('Real SMS transport is disabled in tests');
    // A client built without a transport uses the real one, and is therefore refused too.
    await expect(createFast2SmsClient({ apiKey: FAKE_SMS_KEY }).send('9876543210', 'm')).rejects.toMatchObject({ reason: 'provider_error' });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  test('outside tests the real transport is fetch', async () => {
    const saved = process.env.NODE_ENV;
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue('response');
    process.env.NODE_ENV = 'production';
    try {
      await expect(realTransport('https://example.invalid', { method: 'POST' })).resolves.toBe('response');
      expect(fetchSpy).toHaveBeenCalledWith('https://example.invalid', { method: 'POST' });
    } finally {
      process.env.NODE_ENV = saved;
      fetchSpy.mockRestore();
    }
  });

  test('sanitize removes the key and control characters and bounds the length', () => {
    expect(sanitize(`a${FAKE_SMS_KEY}b\nc`, FAKE_SMS_KEY)).toBe('a[REDACTED]b c');
    expect(sanitize('y'.repeat(900), FAKE_SMS_KEY)).toHaveLength(500);
  });
});
