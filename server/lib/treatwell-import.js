'use strict';

const crypto=require('crypto');
const U=require('./util');
const H=require('./http');

const MAX_BYTES=8*1024*1024;
const MAX_ROWS=50000;

function parseRows(text){
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'&&text[i+1]==='"'){field+='"';i++;}
      else if(ch==='"')quoted=false;
      else field+=ch;
      continue;
    }
    if(ch==='"'&&field===''){quoted=true;continue;}
    if(ch===';'){row.push(field);field='';continue;}
    if(ch==='\r'||ch==='\n'){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(field);rows.push(row);row=[];field='';continue;
    }
    field+=ch;
  }
  if(quoted)throw H.bad('Il CSV contiene virgolette non chiuse.');
  if(field.length||row.length){row.push(field);rows.push(row);}
  return rows;
}

function isoDate(value){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))return null;
  const date=new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(+date)||date.toISOString().slice(0,10)!==value?null:value;
}

function duplicateCount(entries){
  const counts=new Map();
  for(const {value,row} of entries){
    if(!value)continue;
    if(!counts.has(value))counts.set(value,new Set());
    counts.get(value).add(row);
  }
  let groups=0,extraRows=0;
  for(const rows of counts.values())if(rows.size>1){groups++;extraRows+=rows.size-1;}
  return {groups,extraRows};
}

function parseTreatwellCsv(input){
  const buffer=Buffer.isBuffer(input)?input:Buffer.from(input||'');
  if(!buffer.length)throw H.bad('Il file CSV è vuoto.');
  if(buffer.length>MAX_BYTES)throw H.bad('Il CSV supera il limite di 8 MB.');
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer).replace(/^\uFEFF/,'');}
  catch{throw H.bad('Il CSV deve essere codificato in UTF-8.');}
  const parsed=parseRows(text);
  if(parsed.length<2)throw H.bad('Il CSV non contiene intestazioni e clienti.');
  if(parsed[0].length===1&&/^treatwell-pro-customers-/i.test(parsed[0][0]))parsed.shift();
  const headers=parsed.shift();
  const lower=headers.map(header=>header.trim().toLowerCase());
  if(headers.length<2||lower.some(header=>!header))throw H.bad('Le intestazioni del CSV non sono valide.');
  if(new Set(lower).size!==lower.length)throw H.bad('Il CSV contiene intestazioni duplicate.');
  const index=new Map(lower.map((header,i)=>[header,i]));
  for(const required of ['firstname','lastname','phonenumber','email']){
    if(!index.has(required))throw H.bad(`Nel CSV manca la colonna richiesta: ${required}.`);
  }
  const records=[];
  for(let i=0;i<parsed.length;i++){
    const cells=parsed[i];
    if(cells.length===1&&!cells[0])continue;
    if(!cells.some(value=>value!==''))continue;
    if(cells.length!==headers.length)throw H.bad(`La riga ${i+1} ha un numero di colonne diverso dall’intestazione.`);
    const data=Object.fromEntries(headers.map((header,n)=>[header,cells[n]]));
    const get=key=>cells[index.get(key)]||'';
    const birthRaw=get('dateofbirth');
    const acquisitionRaw=get('acquisitiondate');
    const gender=get('gender').trim().toLowerCase();
    const primaryPhone=get('phonenumber');
    const alternatePhone=get('alternatephonenumber');
    const phoneNorm=U.normPhone(primaryPhone)||null;
    records.push({
      row_number:records.length+1,
      data,
      first_name:get('firstname'),
      last_name:get('lastname')||null,
      phone:primaryPhone||null,
      phone_norm:phoneNorm,
      email:get('email')||null,
      birth_date:isoDate(birthRaw),
      audience:gender==='f'?'donna':gender==='m'?'uomo':null,
      notes:get('notes')||null,
      acquisition_date:isoDate(acquisitionRaw),
      source_customer_id:get('externalid')||null,
      _phone_values:[primaryPhone,alternatePhone].map(value=>U.normPhone(value)).filter(Boolean),
      _email_value:get('email').trim().toLowerCase(),
      _has_contact:!!([primaryPhone,alternatePhone,get('email')].some(value=>value.trim())),
      _invalid_birth_date:!!(birthRaw&&!isoDate(birthRaw)),
      _unsupported_gender:!!(gender&&!['f','m'].includes(gender)),
    });
    if(records.length>MAX_ROWS)throw H.bad(`Il CSV supera il limite di ${MAX_ROWS} clienti.`);
  }
  if(!records.length)throw H.bad('Nel CSV non ci sono clienti da importare.');
  const phones=duplicateCount(records.flatMap(record=>[...new Set(record._phone_values)].map(value=>({value,row:record.row_number}))));
  const emails=duplicateCount(records.map(record=>({value:record._email_value,row:record.row_number})));
  const stats={
    record_count:records.length,
    without_contact:records.filter(record=>!record._has_contact).length,
    missing_first_name:records.filter(record=>!record.first_name).length,
    missing_last_name:records.filter(record=>!record.last_name).length,
    duplicate_phone_groups:phones.groups,
    duplicate_phone_values:phones.extraRows,
    duplicate_email_groups:emails.groups,
    duplicate_email_values:emails.extraRows,
    invalid_birth_dates:records.filter(record=>record._invalid_birth_date).length,
    unsupported_genders:records.filter(record=>record._unsupported_gender).length,
  };
  for(const record of records){
    delete record._phone_values;delete record._email_value;delete record._has_contact;
    delete record._invalid_birth_date;delete record._unsupported_gender;
  }
  return {headers,records,stats,sha256:crypto.createHash('sha256').update(buffer).digest('hex')};
}

module.exports={parseTreatwellCsv,MAX_BYTES,MAX_ROWS};
