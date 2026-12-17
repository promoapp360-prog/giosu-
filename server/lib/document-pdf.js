'use strict';
// PDF testuale multipagina senza dipendenze. Font PDF standard, codifica WinAnsi.
function ansi(text) {
  const map={'€':128,'’':146,'‘':145,'“':147,'”':148,'–':150,'—':151,'…':133,'•':149};
  return String(text).normalize('NFC').replace(/[\r\n\t]/g,' ').split('').map(c=>map[c]!==undefined?String.fromCharCode(map[c]):c.charCodeAt(0)<=255?c:'?').join('');
}
const escape = text => ansi(text).replace(/([\\()])/g,'\\$1');
function pdf(lines) {
  const wrapped=lines.flatMap(x=>{
    const words=String(x).split(/\s+/), rows=[];let line='';
    for(const word of words) { if((line+' '+word).length>88 && line){rows.push(line);line='';} line+=(line?' ':'')+word; }
    rows.push(line);return rows;
  });
  const pages=[];for(let i=0;i<Math.max(1,wrapped.length);i+=48) pages.push(wrapped.slice(i,i+48));
  const objs=[null,'<< /Type /Catalog /Pages 2 0 R >>',null,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'];
  const kids=[];
  pages.forEach((page,i)=>{
    const id=objs.length; kids.push(`${id} 0 R`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${id+1} 0 R >>`);
    const text=`BT /F1 11 Tf 48 790 Td 15 TL\n${page.map(x=>`(${escape(x)}) Tj T*`).join('\n')}\nET\nBT /F1 9 Tf 48 30 Td (Documento non fiscale - ${i+1}/${pages.length}) Tj ET`;
    objs.push(`<< /Length ${Buffer.byteLength(text,'latin1')} >>\nstream\n${text}\nendstream`);
  });
  objs[2]=`<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(' ')}] >>`;
  let output='%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';const offsets=[0];
  for(let i=1;i<objs.length;i++){offsets[i]=Buffer.byteLength(output,'latin1');output+=`${i} 0 obj\n${objs[i]}\nendobj\n`;}
  const xref=Buffer.byteLength(output,'latin1');output+=`xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for(let i=1;i<objs.length;i++)output+=`${String(offsets[i]).padStart(10,'0')} 00000 n \n`;
  output+=`trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output,'latin1');
}
module.exports={pdf};
