import { useEffect, useState } from 'react';
import { api } from '../api';
import type { CompanyFilter } from '../App';
import { DeliveryList, type Delivery, type Person } from '../components/DeliveryList';
import { usePoll } from '../usePoll';

/** Everything on its way to a customer, or to or from a supplier. New ones are made from the sale or the workshop job. */
export function Deliveries({ co }: { co: CompanyFilter }) {
  const [show, setShow] = useState('open');
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => { api<Person[]>('GET', '/api/users').then(setPeople, () => {}); }, []);
  const { data, error, refresh } = usePoll(() => api<Delivery[]>('GET', `/api/deliveries?show=${show}${co !== 'all' ? `&companyId=${co}` : ''}`), [co, show]);
  return (
    <main className="pad" style={{ maxWidth: 900 }}>
      <div className="dhead"><h1>Deliveries and collections</h1>
        <div className="show"><label htmlFor="dsh">Show</label><select id="dsh" value={show} onChange={(e) => setShow(e.target.value)}><option value="open">Open</option><option value="all">All</option></select></div></div>
      {error && <p className="err">{error}</p>}
      {data && !data.length && <p className="mute">{show === 'open' ? 'Nothing is on its way.' : 'No deliveries yet.'} To deliver a sale, make its note under <a href="#/stock/pod">Stock &gt; Sales without a POD</a>. To send an item to a supplier, open it in the <a href="#/workshop">Workshop</a> and choose "Sent out for repair".</p>}
      <div className="panel" hidden={!data?.length}><DeliveryList list={data ?? []} people={people} withJob onChanged={refresh} /></div>
    </main>
  );
}
