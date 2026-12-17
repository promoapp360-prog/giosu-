'use strict';

function securityHeaders(env = process.env) {
  const production = env.NODE_ENV === 'production' || !!env.REPLIT_DEPLOYMENT;
  const replitPreview = !production && !!env.REPLIT_DEV_DOMAIN;
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': [
      "default-src 'self'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "script-src 'self'",
      "connect-src 'self'",
      "frame-src https://www.google.com https://maps.google.com https://www.instagram.com",
      "base-uri 'self'",
      "form-action 'self'",
      replitPreview
        ? "frame-ancestors 'self' https://replit.com https://*.replit.com"
        : "frame-ancestors 'self'",
    ].join('; '),
  };
  // SAMEORIGIN would reject the workspace iframe, whose origin is replit.com.
  if (!replitPreview) headers['X-Frame-Options'] = 'SAMEORIGIN';
  if (production) headers['Strict-Transport-Security'] = 'max-age=31536000';
  return headers;
}

module.exports = securityHeaders;
