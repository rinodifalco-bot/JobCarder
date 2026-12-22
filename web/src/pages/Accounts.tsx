import { useState } from 'react';
import { api, can } from '../api';
import type { CompanyFilter } from '../App';
import { companyShort, dayhm, STATUS_LABEL } from '../format';
import { usePoll } from '../usePoll';
import { rand } from './Costing';

interface Row {
  id: string; job_no: string; company_id: string; customer_name: string; job_type: string | null; status: string; done_at: string | null;
  accounting_status: string; accounting_ref: string | null; costing_total: number | null; costing_note: string | null; costed_at: string | null;
  accounts_sent_at: string | null; accounts_done_at: string | null; sent_by: string | null; done_by: string | null; customer_accounting_ref: string | null;
}

const TABS: [string, string][] = [['sent', 'Waiting for accounts'], ['uncosted', 'Finished, not costed'], ['ready', 'Being costed'], ['invoiced', 'Captured']];

export function Accounts({ co }: { co: CompanyFilter }) {
  const [tab, setTab] = useState(can('accounts.capture') ? 'sent' : 'uncosted');
  const params = new URLSearchParams({ status: tab, ...(co !== 'all' ? { companyId: co } : {}) });
  const { data } = usePoll(() => api<Row[]>('GET', `/api/accounts?${params}`), [tab, co], 15000);
  const rows = data ?? [];
  const sum = rows.reduce((s, r) => s + (r.costing_total ?? 0), 0);

  const csv = () => {
    const esc = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Job', 'Company', 'Customer', 'Omnibooks account', 'Job type', 'Total incl VAT', 'Note', 'Sent', 'Invoice'];
    const body = rows.map((r) => [r.job_no, companyShort(r.company_id), r.customer_name, r.customer_accounting_ref, r.job_type, r.costing_total?.toFixed(2), r.costing_note, r.accounts_sent_at, r.accounting_ref].map(esc).join(','));
    const url = URL.createObjectURL(new Blob([[head.join(','), ...body].join('\r\n')], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = `accounts-${tab}.csv`; a.click(); URL.revokeObjectURL(url);
  };

  return (
    <main className="pad accounts">
      <h1>Accounts</h1>
      <p className="mute small">Finished jobs are costed in the office (parts, labour, other charges), then sent here. Accounts capture the invoice in Omnibooks and mark it done with the invoice number.</p>
      <div className="show"><label htmlFor="accshow">Show</label>
        <select id="accshow" value={tab} onChange={(e) => setTab(e.target.value)}>{TABS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      <div className="scroll"><table>
        <thead><tr><th>Job</th><th>Customer</th><th>{tab === 'uncosted' ? 'Finished' : tab === 'invoiced' ? 'Captured' : tab === 'sent' ? 'Sent' : 'Costed'}</th>
          {tab !== 'uncosted' && <th className="num">Total incl. VAT</th>}<th>{tab === 'invoiced' ? 'Invoice' : 'Note'}</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td><a href={`#/costing/${r.id}`}>{r.job_no}</a><br /><span className={`chip ${r.company_id}`}>{companyShort(r.company_id)}</span></td>
            <td>{r.customer_name}{r.customer_accounting_ref && <span className="mute small block">Omnibooks: {r.customer_accounting_ref}</span>}<span className="mute small block">{r.job_type}</span></td>
            <td>{tab === 'uncosted' ? <>{dayhm(r.done_at)}<span className="mute small block">{STATUS_LABEL[r.status]}</span></> :
              tab === 'invoiced' ? <>{dayhm(r.accounts_done_at)}<span className="mute small block">{r.done_by}</span></> :
              tab === 'sent' ? <>{dayhm(r.accounts_sent_at)}<span className="mute small block">{r.sent_by}</span></> : dayhm(r.costed_at)}</td>
            {tab !== 'uncosted' && <td className="num">{r.costing_total != null ? rand(r.costing_total) : '–'}</td>}
            <td>{tab === 'invoiced' ? r.accounting_ref : r.costing_note}</td>
          </tr>
        ))}</tbody>
        {(tab === 'sent' || tab === 'invoiced') && rows.length > 0 && <tfoot><tr><th colSpan={3}>{rows.length} job(s)</th><th className="num">{rand(sum)}</th><th /></tr></tfoot>}
      </table></div>
      {!rows.length && <p className="mute">Nothing here.</p>}
      {rows.length > 0 && <div className="actions"><button onClick={csv}>Download for Excel (CSV)</button></div>}
    </main>
  );
}
