// Small, valid placeholder files standing in for CAD derived outputs (STEP, PDF),
// so a platform without CAD still shows derived outputs on the demo items.
// Each file says plainly that it is a placeholder.
import crypto from 'node:crypto';

export function stepFile(code, title) {
  const text = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('Blast Radius demo placeholder for ${code} ${title}. Not a real CAD export.'),'2;1');`,
    `FILE_NAME('${code}.stp','2026-01-01T00:00:00',('Blast Radius seeder'),(''),'','','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    'ENDSEC;',
    'DATA;',
    'ENDSEC;',
    'END-ISO-10303-21;',
    ''
  ].join('\n');
  return Buffer.from(text, 'latin1');
}

// A one-page PDF with two lines of text, built by hand with a correct xref table.
export function pdfFile(code, title) {
  const esc = (s) => String(s).replace(/[\\()]/g, (c) => '\\' + c).replace(/[^\x20-\x7e]/g, '?');
  const content = `BT /F1 20 Tf 72 760 Td (${esc(`${code} ${title}`)}) Tj 0 -30 Td /F1 12 Tf (${esc('Blast Radius demo placeholder. Not a real CAD export.')}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => { out += `${String(o).padStart(10, '0')} 00000 n \n`; });
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');
