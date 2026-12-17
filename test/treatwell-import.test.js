'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseTreatwellCsv}=require('../server/lib/treatwell-import');

test('Treatwell CSV conserva i campi originali e i valori vuoti',()=>{
  const csv=[
    'treatwell-pro-customers-test',
    'firstname;lastname;phonenumber;alternatephonenumber;email;dateofbirth;gender;notes;externalid',
    'Ada;Luce;+39 02 123456;;ada@example.invalid;1990-04-03;f;"Nota; con ""virgolette""";42',
    'Senza;;; ;;;m;;',
    '',
  ].join('\r\n');
  const result=parseTreatwellCsv(Buffer.from(csv,'utf8'));
  assert.equal(result.records.length,2);
  assert.deepEqual(result.headers,['firstname','lastname','phonenumber','alternatephonenumber','email','dateofbirth','gender','notes','externalid']);
  assert.equal(result.records[0].first_name,'Ada');
  assert.equal(result.records[0].audience,'donna');
  assert.equal(result.records[0].birth_date,'1990-04-03');
  assert.equal(result.records[0].data.notes,'Nota; con "virgolette"');
  assert.equal(result.records[1].first_name,'Senza');
  assert.equal(result.records[1].phone,null);
  assert.equal(result.records[1].data.phonenumber,'');
  assert.equal(result.stats.without_contact,1);
  assert.equal(result.stats.duplicate_phone_values,0);
  assert.match(result.sha256,/^[a-f0-9]{64}$/);
});

test('importa senza unire righe che condividono un recapito',()=>{
  const csv=[
    'firstname;lastname;phonenumber;email',
    'Ada;Luce;+39021234567;ada@example.invalid',
    'Ada;Rosa;+39 02 1234567;ada@example.invalid',
  ].join('\n');
  const result=parseTreatwellCsv(Buffer.from(csv));
  assert.equal(result.records.length,2);
  assert.equal(result.stats.duplicate_phone_values,1);
  assert.equal(result.stats.duplicate_email_values,1);
});

test('preserva anche le intestazioni originali con spazi',()=>{
  const result=parseTreatwellCsv(Buffer.from(' firstname ;lastname;phonenumber;email\nAda;Luce;+39021234567;ada@example.invalid'));
  assert.equal(result.headers[0],' firstname ');
  assert.equal(result.records[0].data[' firstname '],'Ada');
  assert.equal(result.records[0].first_name,'Ada');
});

test('rifiuta righe malformate e intestazioni duplicate senza esporre i valori',()=>{
  assert.throws(()=>parseTreatwellCsv(Buffer.from('firstname;lastname;phonenumber;email\nAda;Luce;+39')),/numero di colonne/);
  assert.throws(()=>parseTreatwellCsv(Buffer.from('firstname;firstname;phonenumber;email\nAda;Luce;+39;ada@example.invalid')),/intestazioni duplicate/);
  assert.throws(()=>parseTreatwellCsv(Buffer.concat([
    Buffer.from('firstname;lastname;phonenumber;email\n'),
    Buffer.from([0xff]),
  ])),/UTF-8/);
});
