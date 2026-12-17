'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
test('Gmail resta disattivato senza configurazione e usa soltanto SMTP TLS con contenuti protetti', () => {
  const script = `
    const assert=require('node:assert/strict'),nodemailer=require('nodemailer'),mail=require('./server/lib/gmail-mail');
    const tenant={settings:{brand:{name:'Salone sintetico\\r\\nTest'}}};
    let calls=0,closed=0,mode='ok';
    nodemailer.createTransport=options=>{
      calls++;assert.equal(options.host,'smtp.gmail.com');assert.equal(options.port,465);assert.equal(options.secure,true);
      assert.equal(options.tls.rejectUnauthorized,true);assert.equal(options.logger,false);assert.equal(options.debug,false);
      return {close(){closed++;},async sendMail(m){
        assert.equal(m.from.address,'salone@example.invalid');assert.equal(m.from.name,'Salone sinteticoTest');
        assert.equal(m.disableFileAccess,true);assert.equal(m.disableUrlAccess,true);assert(m.html.includes('&lt;test&gt;'));
        if(mode==='throw')throw new Error('Errore sintetico da non esporre');
        return{accepted:mode==='ok'?['destinatario@example.invalid']:[]};
      }};
    };
    (async()=>{
      assert.equal(mail.ready(),false);
      assert.equal((await mail.send(tenant,'destinatario@example.invalid','Oggetto','<test>')).status,'non_configurato');
      assert.equal(calls,0);
      Object.assign(process.env,{GMAIL_ENABLED:'true',GMAIL_USER:'salone@example.invalid',GMAIL_APP_PASSWORD:'not-a-real-password',PUBLIC_BASE_URL:'http://salone.example.invalid'});
      assert.equal(mail.ready(),false);
      process.env.PUBLIC_BASE_URL='https://salone.example.invalid';
      assert.equal(mail.ready(),true);
      assert.equal((await mail.send(tenant,'destinatario@example.invalid','Oggetto','<test>')).status,'inviato');
      mode='rejected';assert.equal((await mail.send(tenant,'destinatario@example.invalid','Oggetto','<test>')).status,'errore');
      mode='throw';assert.deepEqual(await mail.send(tenant,'destinatario@example.invalid','Oggetto','<test>'),{status:'errore'});
      assert.equal(closed,3);
      // Configurazione pura: non inizializzare né collegare un database reale.
      require.cache[require.resolve('./server/lib/db')]={exports:{}};
      const notifications=require('./server/lib/notifications');
      Object.assign(process.env,{WAITLIST_INVITES_ENABLED:'true',WAITLIST_INVITE_PROVIDER:'gmail',
        WAITLIST_INVITE_TTL_MIN:'120',WAITLIST_INVITE_PRIORITY:'fifo'});
      delete process.env.WAITLIST_INVITE_EMAIL_FROM;
      const invite=notifications.waitlistInviteConfig();
      assert.equal(invite.enabled,true);assert.equal(invite.provider,'gmail');
      assert.equal(invite.sender,'salone@example.invalid');
      assert.equal((await mail.send(tenant,'Name <destinatario@example.invalid>','Oggetto','<test>')).status,'errore');
      assert.equal((await mail.send(tenant,'uno@example.invalid,due@example.invalid','Oggetto','<test>')).status,'errore');
      assert.equal(calls,3);
      process.env.PUBLIC_BASE_URL='https://user:password@salone.example.invalid';assert.equal(mail.ready(),false);
    })().catch(e=>{console.error(e);process.exitCode=1;});
  `;
  const r = spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(r.status, 0, `Controllo Gmail fallito: nessuna connessione o credenziale reale usata. ${r.stderr || r.stdout}`);
});
