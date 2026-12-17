'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const securityHeaders = require('../server/lib/security-headers');

test('Replit development preview permits the workspace iframe', () => {
  const headers = securityHeaders({ NODE_ENV: 'development', REPLIT_DEV_DOMAIN: 'example.replit.dev' });
  assert.equal(headers['X-Frame-Options'], undefined);
  assert.ok(headers['Content-Security-Policy'].includes("frame-ancestors 'self' https://replit.com https://*.replit.com"));
  assert.ok(headers['Content-Security-Policy'].includes("script-src 'self'"));
});

test('production and published deployments retain anti-framing protection', () => {
  for (const env of [
    { NODE_ENV: 'production', REPLIT_DEV_DOMAIN: 'example.replit.dev' },
    { REPLIT_DEPLOYMENT: '1', REPLIT_DEV_DOMAIN: 'example.replit.dev' },
    {},
  ]) {
    const headers = securityHeaders(env);
    assert.equal(headers['X-Frame-Options'], 'SAMEORIGIN');
    assert.ok(headers['Content-Security-Policy'].endsWith("frame-ancestors 'self'"));
  }
});
