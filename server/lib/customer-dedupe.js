'use strict';

const U = require('./util');

async function findPhoneDuplicate(client, tenantId, phone, excludingId = null) {
  const phoneNorm = U.normPhone(phone);
  if (!phoneNorm) return null;

  // Serializza le creazioni e le modifiche con lo stesso numero nel singolo tenant.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`customer-phone:${tenantId}:${phoneNorm}`]);
  return client.one(
    `SELECT id, first_name, last_name FROM customers
      WHERE tenant_id=$1 AND phone_norm=$2 AND NOT anonymized
        AND ($3::int IS NULL OR id<>$3)
      ORDER BY id LIMIT 1`,
    [tenantId, phoneNorm, excludingId],
  );
}

module.exports = { findPhoneDuplicate };
