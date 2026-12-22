import { useState } from 'react';
import { api, type Me } from '../api';
import type { CompanyFilter } from '../App';
import { itemName } from '../components/DeliveryList';
import { CustomerUpdate, SupplierChase, type UpdateJob } from '../components/Updates';
import { companyShort, showDay } from '../format';
import { usePoll } from '../usePoll';

type Row = UpdateJob & { company_id: string; supplier_due: string | null; customer_due: string | null };

/** Suppliers to ask and customers to update today. */
export function Chase({ co, me }: { co: CompanyFilter; me: Me }) {
  const { data, error, refresh } = usePoll(() => api<{ suppliers: Row[]; customers: Row[]; later: Row[] }>('GET', `/api/chase${co !== 'all' ? `?companyId=${co}` : ''}`), [co]);
  const [open, setOpen] = useState('');
  const [msg, setMsg] = useState('');
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setMsg('');
    try { await fn(); setMsg(done); setOpen(''); refresh(); } catch (e) { setMsg((e as Error).message); }
  };
  const list = (rows: Row[], kind: 'supplier' | 'customer') => (
    <ul className="cards">{rows.map((j) => {
      const key = `${kind}-${j.id}`;
      return (
        <li key={key}>
          <div className="row2">
            <span><a href={`#/jobs/${j.id}`}><b>{j.job_no}</b></a> <span className={`chip ${j.company_id}`}>{companyShort(j.company_id)}</span> <b>{kind === 'supplier' ? j.repair_vendor : j.customer_name}</b><br />
              <span className="small mute">{itemName(j)}{kind === 'supplier' ? ` · for ${j.customer_name}` : ''}</span><br />
              <span className="why amber">{kind === 'supplier' ? j.supplier_due : j.customer_due}</span></span>
            <button className="sm" aria-expanded={open === key} onClick={() => { setMsg(''); setOpen(open === key ? '' : key); }}>{open === key ? 'Close' : kind === 'supplier' ? 'Ask or record answer' : 'Update customer'}</button>
          </div>
          {open === key && (kind === 'supplier' ? <SupplierChase j={j} me={me} act={act} open /> : <CustomerUpdate j={j} me={me} act={act} open />)}
        </li>
      );
    })}</ul>
  );
  return (
    <main className="pad" style={{ maxWidth: 900 }}>
      <h1>Chase today</h1>
      {(error || msg) && <p className={error ? 'err' : 'mute'} role="status">{error || msg}</p>}
      {data && <>
        <section className="panel"><h2>Ask the supplier ({data.suppliers.length})</h2>
          {data.suppliers.length ? list(data.suppliers, 'supplier') : <p className="mute">No supplier to ask today.</p>}
          {data.later.length > 0 && <details><summary>Also at a supplier, not due yet ({data.later.length})</summary>
            <div className="scroll"><table><thead><tr><th>Job</th><th>Supplier</th><th>Supplier says</th><th>Expected back</th><th>Ask again</th></tr></thead>
              <tbody>{data.later.map((j) => <tr key={j.id}><td><a href={`#/jobs/${j.id}`}>{j.job_no}</a><br /><span className="small mute">{itemName(j)}</span></td><td>{j.repair_vendor}</td><td>{j.vendor_status ?? 'Nothing yet'}</td>
                <td>{j.vendor_due ? showDay(j.vendor_due) : 'No date yet'}</td><td>{j.vendor_followup ? showDay(j.vendor_followup) : ''}</td></tr>)}</tbody></table></div></details>}
        </section>
        <section className="panel" style={{ marginTop: 16 }}><h2>Update the customer ({data.customers.length})</h2>
          {data.customers.length ? list(data.customers, 'customer') : <p className="mute">Every customer with an item in the workshop is up to date.</p>}
        </section>
      </>}
    </main>
  );
}
