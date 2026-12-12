import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, token } from '../api';
import type { Company } from './Settings';

interface Card { id: string; job_no: string; company_id: string; customer_name: string; item_description: string | null; item_make: string | null; item_model: string | null; item_serial: string | null; booked_in_at: string | null; created_at: string }

/**
 * Label for the item, sized to the company's label setting. Prints through the Zebra's normal Windows driver
 * (choose the label printer and "actual size"), or download a ZPL file to send to the printer directly.
 */
export function Label({ id }: { id: string }) {
  const [c, setC] = useState<Card | null>(null);
  const [co, setCo] = useState<Company | null>(null);
  const [qr, setQr] = useState('');
  useEffect(() => {
    api<Card>('GET', `/api/cards/${id}`).then(async (card) => {
      setC(card);
      setCo((await api<Company[]>('GET', '/api/companies')).find((x) => x.id === card.company_id) ?? null);
      setQr(await QRCode.toDataURL(card.job_no, { margin: 0, width: 300, errorCorrectionLevel: 'M' }));
    });
  }, [id]);
  if (!c || !co) return <main className="pad"><p className="mute">Loading…</p></main>;
  const w = co.label_width_mm;
  const h = co.label_height_mm;
  const item = [c.item_make, c.item_model].filter(Boolean).join(' ') || c.item_description || '';
  const date = new Date(c.booked_in_at ?? c.created_at).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });

  const downloadZpl = async () => {
    const res = await fetch(`/api/cards/${id}/label.zpl`, { headers: { authorization: `Bearer ${token.get()}` } });
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: `${c.job_no}.zpl` });
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="labelpage">
      <style>{`@media print { @page { size: ${w}mm ${h}mm; margin: 0; } }`}</style>
      <div className="noprint bar">
        <button className="pri" onClick={() => { window.print(); api('POST', `/api/cards/${id}/label-printed`).catch(() => {}); }}>Print label</button>
        <button onClick={downloadZpl}>Download ZPL file</button>
        <a href={`#/jobs/${c.id}`}>Go to the job card</a>
      </div>
      <p className="noprint mute small">Label size {w} × {h} mm (change it in Settings). Print to the Zebra at actual size, no scaling.</p>
      <div className="label" style={{ width: `${w}mm`, height: `${h}mm` }}>
        {qr && <img src={qr} alt={`QR code for ${c.job_no}`} style={{ height: `${h - 4}mm`, width: `${h - 4}mm` }} />}
        <div className="lt">
          <b style={{ fontSize: `${h * 0.22}mm` }}>{c.job_no}</b>
          <span className="cu">{c.customer_name}</span>
          <span>{item}{c.item_serial ? ` · ${c.item_serial}` : ''}</span>
          <span>In {date}</span>
        </div>
      </div>
    </div>
  );
}
