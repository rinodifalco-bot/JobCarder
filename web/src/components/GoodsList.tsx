import type { Goods } from '../format';

/** What is on a delivery note for a sale: on the driver's phone, where the customer signs, and on paper. */
export function GoodsList({ goods }: { goods: Goods[] }) {
  return (
    <table className="goods"><thead><tr><th>Item</th><th className="num">Quantity</th></tr></thead>
      <tbody>{goods.map((g, i) => <tr key={i}><td>{g.name}{g.serials.length > 0 && <span className="small block">Serial {g.serials.join(', ')}</span>}</td><td className="num">{g.qty}{g.unit && g.unit !== 'each' ? ` ${g.unit}` : ''}</td></tr>)}</tbody></table>
  );
}
