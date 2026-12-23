// Synthetic values only. Expected output follows jamditis/jawn-ops#1364's smoke cases (#1360).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactingTransport, redactText } from '../../scripts/cms-debug-browser-redact.mjs';

test('a credential-named JSON field masks a value of any type', () => {
  assert.equal(redactText('{"tokens":["fake-array-1360"],"note":"kept"}'), '{"tokens":"[redacted]","note":"kept"}');
  assert.equal(redactText('{"secret":{"inner":"fake-object-1360","n":[1,{"a":"}"}]},"ok":true}'), '{"secret":"[redacted]","ok":true}');
  assert.equal(redactText('{"password":1360123456}'), '{"password":"[redacted]"}');
  assert.equal(redactText('{"password":true,"session":null}'), '{"password":"[redacted]","session":"[redacted]"}');
  assert.equal(redactText('{"payload":"{\\"apiKey\\":[\\"fake-nested-1360\\"]}"}'), '{"payload":"{\\"apiKey\\":\\"[redacted]\\"}"}');
});

test('only "code" keeps a readable error code', () => {
  assert.equal(redactText('{"code":"session_expired"}'), '{"code":"session_expired"}');
  assert.equal(redactText('{"key":"fake_alpha_beta"}'), '{"key":"[redacted]"}');
  assert.equal(redactText('/api?x=1&key=fake_alpha_beta'), '/api?x=1&key=[redacted]');
  assert.equal(redactText('/api?x=1&sig=fake_alpha_beta&auth=fake_gamma_delta'), '/api?x=1&sig=[redacted]&auth=[redacted]');
});

test('a Firestore status code in a problem report stays readable', () => {
  const report = (code) => JSON.stringify({ consoleLogs: [{ level: 'warn', message:
    `@firebase/firestore: Firestore (12.0.0): RestConnection RPC 'Commit' 0x1a2b failed with error:  {"code":"${code}","name":"FirebaseError"} url:  https://firestore.googleapis.com/v1/documents:commit` }] });
  for (const code of ['aborted', 'unavailable', 'deadline-exceeded']) {
    assert.equal(redactText(report(code)), report(code));
  }
  for (const code of ['fakecode', 'fake-code-1360', 'aborted-1360']) {
    assert.equal(redactText(report(code)), report('[redacted]'));
  }
  assert.equal(redactText('{"key":"aborted"}'), '{"key":"[redacted]"}');
});

test('a namespaced parameter name keeps its credential name', () => {
  assert.equal(redactText('/login?user=agent&login:password=FAKE-1360'), '/login?user=agent&login:password=[redacted]');
  assert.equal(redactText('GET https://cms.example.org/pair?code=FAKE-1360&x=1'), 'GET https://cms.example.org/pair?code=[redacted]&x=1');
  // A path with "=" or a URL-valued parameter cannot hide a later credential.
  assert.equal(redactText('#2 [GET] https://cms.example.org/a=b?token=FAKE-1360&view=1'), '#2 [GET] https://cms.example.org/a=b?token=[redacted]&view=1');
  assert.equal(redactText('/sign-in?next=/cms?token=FAKE-1360'), '/sign-in?next=/cms?token=[redacted]');
  assert.equal(redactText('/login?password=fake?1360'), '/login?password=[redacted]');
});

test('a long chain of embedded pairs is scanned in linear time', () => {
  const chain = '#2 [GET] https://cms.example.org/a?next=' + 'a='.repeat(2000) + 'z';
  assert.equal(redactText(chain), chain);
  const queries = '?a=' + '?a='.repeat(20000) + '?token=FAKE-1360';
  assert.ok(redactText(queries).endsWith('?token=[redacted]'));
});

test('a credential value keeps its mask past a later ?name=', () => {
  assert.equal(redactText('#2 [GET] https://cms.example.org/login?password=first?hint=FAKE-1360&view=1'),
    '#2 [GET] https://cms.example.org/login?password=[redacted]&view=1');
  assert.equal(redactText('#2 [GET] https://cms.example.org/pair?code=session_expired?hint=FAKE-1360&view=1'),
    '#2 [GET] https://cms.example.org/pair?code=[redacted]&view=1');
  assert.equal(redactText('/pair?code=session_expired&x=1'), '/pair?code=session_expired&x=1');
});

test('binary MCP content passes unchanged while its text parts are redacted', () => {
  // Valid base64 that the text rules read as a "...jwt...=" pair (the screenshot "Invalid Base64 string" failure).
  const data = 'AjwtAA==';
  const sent = [];
  const transport = redactingTransport({ send: (message) => sent.push(message) });
  transport.send({
    result: {
      content: [
        { type: 'text', text: 'token=fake-text-1791' },
        { type: 'image', data, mimeType: 'image/jpeg' },
        { type: 'audio', data, mimeType: 'audio/wav' },
        { type: 'resource', resource: { uri: 'file:///shot.jpeg', blob: data } },
      ],
    },
  });
  const [text, image, audio, resource] = sent[0].result.content;
  assert.equal(text.text, 'token=[redacted]');
  assert.equal(image.data, data);
  assert.equal(audio.data, data);
  assert.equal(resource.resource.blob, data);
});
