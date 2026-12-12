import { useEffect, useState } from 'react';
import { api, can, imageUrl, uploadPhoto, type Me } from '../api';
import { useLists, warrantyText } from '../components/Pick';
import { ago, dayhm, dur, hm, isOnline, reached, STATUS_LABEL, STEPS } from '../format';
import { usePoll } from '../usePoll';
import { CardForm } from './CardForm';
import { accLabel } from './Costing';
import { Hit, type BibleHit } from './Bible';
import { PartPicker } from '../components/PartPicker';
import { WorkshopPanel, type WorkshopFields } from '../components/WorkshopPanel';

interface Detail extends WorkshopFields {
  id: string; job_no: string; company_id: string; kind: string; status: string; customer_name: string; site_address: string | null;
  contact_name: string | null; contact_phone: string | null; job_type: string | null; description: string; priority: string;
  due_at: string | null; sent_at: string | null; assigned_to: string | null; tech_name: string | null; tech_last_seen: string | null;
  signed_by_name: string | null; customer_id: string | null; site_id: string | null; created_by_name: string | null; rag: string; reason: string; accounting_status: string;
  deleted_at: string | null; deleted_by_name: string | null; costed_at: string | null;
  events: { id: number; kind: string; summary: string; client_time: string; server_time: string; actor: string | null }[];
  parts: { id: string; name: string; qty: number; unit: string | null; added_by_name: string | null }[];
  notes: { id: string; body: string; written_at: string; author: string | null; internal: boolean }[];
  attachments: { id: string; kind: string; tag: string | null; taken_at: string }[];
}
interface Tech { id: string; name: string; role: string; active: boolean; companies: string[] | null }

const COMPANY: Record<string, string> = { lanlink: 'LAN Link Networking', goconnect: 'Go Connect Communications' };
const TAG_ORDER = ['Booked in', 'Before', 'During', 'After', 'Damage found'];

function Photo({ id, label }: { id: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    imageUrl(id).then((u) => { url = u; setSrc(u); }, () => {});
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return (
    <>
      <button className="photo" onClick={() => setBig(true)} aria-label={`Open ${label}`}>
        {src ? <img src={src} alt={label} /> : <span className="ph" />}<span>{label}</span>
      </button>
      {big && src && (
        <dialog open className="viewer" onClick={() => setBig(false)}>
          <img src={src} alt={label} /><p>{label}</p><button onClick={() => setBig(false)}>Close</button>
        </dialog>
      )}
    </>
  );
}

export function CardDetail({ id, onChanged }: { id: string; onChanged: () => void; me: Me }) {
  const { data: c, error, refresh } = usePoll(() => api<Detail>('GET', `/api/cards/${id}`), [id]);
  const [techs, setTechs] = useState<Tech[]>([]);
  const [msg, setMsg] = useState('');
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [internal, setInternal] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [finishing, setFinishing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [photoTag, setPhotoTag] = useState('');
  const [uploading, setUploading] = useState('');
  const L = useLists();
  const [fixEdit, setFixEdit] = useState<{ found: string; fix: string } | null>(null);
  const [similar, setSimilar] = useState<BibleHit[]>([]);
  useEffect(() => { setSimilar([]); api<BibleHit[]>('GET', `/api/cards/${id}/similar`).then(setSimilar, () => {}); }, [id]);
  useEffect(() => { api<Tech[]>('GET', '/api/users').then((u) => setTechs(u.filter((x) => x.role === 'tech' && x.active))); }, []);

  if (error && !c) return <div className="panel"><p className="err">{error}</p></div>;
  if (!c) return <div className="panel"><p className="mute">Loading…</p></div>;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setMsg('');
    try { await fn(); setMsg(done); refresh(); onChanged(); } catch (e) { setMsg((e as Error).message); }
  };
  const online = isOnline(c.tech_last_seen);
  const first = (c.tech_name ?? '').split(' ')[0] || 'the technician';
  const notOnPhone = c.status === 'sent';
  const photos = c.attachments.filter((a) => a.kind === 'photo').sort((a, b) => TAG_ORDER.indexOf(a.tag ?? '') - TAG_ORDER.indexOf(b.tag ?? '') || a.taken_at.localeCompare(b.taken_at));
  const signature = c.attachments.find((a) => a.kind === 'signature');
  const deleted = !!c.deleted_at;
  const live = !deleted && c.status !== 'cancelled';
  const canEdit = live && can('cards.edit');

  return (
    <div className="panel detail">
      <span className={`chip ${c.company_id}`}>{COMPANY[c.company_id]}</span>
      <h2>{c.job_no} · {c.customer_name}</h2>
      {deleted && (
        <p className="alert">Deleted by {c.deleted_by_name ?? 'someone'} {ago(c.deleted_at)}. It is hidden from all lists and phones.
          {can('cards.delete') && <> <button className="sm" onClick={() => act(() => api('POST', `/api/cards/${c.id}/restore`, {}), 'Restored.')}>Restore</button></>}</p>
      )}
      {c.status === 'cancelled' ? <p className="alert">Cancelled</p> : (
        <div className="steps">{STEPS.map((s) => <div key={s} className={reached(c.status, s) ? 'on' : ''}>{STATUS_LABEL[s]}</div>)}</div>
      )}

      {notOnPhone && c.rag === 'red' && (
        <p className="alert">This card has not reached {c.tech_name}'s phone. It was sent {ago(c.sent_at)} and the phone was last in touch {ago(c.tech_last_seen)}. Call {first} or reassign the job.</p>
      )}
      {notOnPhone && c.rag !== 'red' && <p className="alert amber">Sent. Waiting for {first}'s phone to confirm it has the card.</p>}
      {!notOnPhone && c.rag === 'red' && <p className="alert">{c.reason}</p>}

      {c.kind === 'workshop' && <WorkshopPanel c={c} act={act} />}
      <dl className="kv">
        <dt>Technician</dt>
        <dd>
          <select aria-label="Technician" value={c.assigned_to ?? ''} disabled={!canEdit}
            onChange={(e) => act(() => api('PATCH', `/api/cards/${c.id}`, { assignedTo: e.target.value || null }), 'Reassigned. The new phone will pick it up on its next sync.')}>
            <option value="">Not assigned</option>
            {techs.filter((t) => t.companies?.includes(c.company_id)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {c.assigned_to && <span className="mute small block"><span className={`dot ${online ? 'on' : 'off'}`} /> Phone {online ? 'online' : `last seen ${ago(c.tech_last_seen)}`}</span>}
        </dd>
        <dt>Site</dt><dd>{c.site_address || '–'}</dd>
        <dt>Contact</dt><dd>{[c.contact_name, c.contact_phone].filter(Boolean).join(' · ') || '–'}</dd>
        <dt>Due</dt><dd>{dayhm(c.due_at)}{c.priority !== 'normal' && <> · <b>{c.priority}</b></>}</dd>
        <dt>Job</dt><dd className="pre">{c.description}</dd>
        {c.kind !== 'workshop' && (c.under_warranty !== null || c.warranty_notes) && <><dt>Warranty</dt><dd>{warrantyText(c.under_warranty)}{c.warranty_notes && ` · ${c.warranty_notes}`}</dd></>}
      </dl>

      <div className="actions">
        {canEdit && c.status !== 'signed' && <button onClick={() => setEditing(true)}>Edit</button>}
        <a className="btn" href={`#/print/${c.id}`}>Print</a>
        {!deleted && c.status !== 'cancelled' && (can('costing.edit') || can('accounts.capture') || c.accounting_status !== 'none') && (
          <a className="btn" href={`#/costing/${c.id}`}>Costing{c.accounting_status !== 'none' ? `: ${accLabel(c.accounting_status, c.costed_at)}` : ''}</a>
        )}
        {live && can('cards.send') && c.status === 'draft' && c.assigned_to && <button className="pri" onClick={() => act(() => api('POST', `/api/cards/${c.id}/send`), 'Sent.')}>Send to {first}'s phone</button>}
        {live && can('cards.send') && ['sent', 'received', 'opened', 'started'].includes(c.status) && <button onClick={() => act(() => api('POST', `/api/cards/${c.id}/send`), 'Resent. The phone gets a fresh copy on its next sync.')}>Resend to phone</button>}
        {canEdit && c.kind !== 'workshop' && !['done', 'signed'].includes(c.status) && (
          <button className="pri" onClick={() => setFinishing('')}>Mark job done</button>
        )}
        {live && can('cards.cancel') && c.status !== 'signed' && (
          <button onClick={() => { setReason(''); setCancelling(true); }}>Cancel job</button>
        )}
        {!deleted && can('cards.delete') && (
          <button className="danger" onClick={() => { const r = window.prompt(`Delete ${c.job_no}? It disappears from all lists and from the phone, and the audit log records it. An admin can restore it. Reason:`); if (r !== null) act(() => api('DELETE', `/api/cards/${c.id}`, { reason: r }), 'Deleted.'); }}>Delete</button>
        )}
      </div>
      {finishing !== null && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); act(() => api('POST', `/api/cards/${c.id}/done`, { note: finishing }).then(() => setFinishing(null)), 'Marked done. You can now cost it and send it to accounts.'); }}>
          <h4>Mark {c.job_no} done</h4>
          <p className="mute small">For work finished without the phone app. The job history and audit log show that the office marked it done.</p>
          <label htmlFor="fn">Note (optional)</label>
          <input id="fn" value={finishing} onChange={(e) => setFinishing(e.target.value)} placeholder="e.g. Tech phoned in, all points tested" />
          <div className="actions"><button className="pri sm">Mark done</button><button type="button" className="sm" onClick={() => setFinishing(null)}>Cancel</button></div>
        </form>
      )}
      {cancelling && (
        <form className="sub" onSubmit={(e) => { e.preventDefault(); act(() => api('POST', `/api/cards/${c.id}/cancel`, { reason }).then(() => setCancelling(false)), 'Cancelled.'); }}>
          <h4>Cancel {c.job_no}</h4>
          <label htmlFor="cr">Reason</label>
          <input id="cr" list="crl" autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} required placeholder="Choose or type a reason" />
          <datalist id="crl">{(L.cancel_reason ?? []).map((r) => <option key={r} value={r} />)}</datalist>
          <div className="actions"><button className="pri sm">Cancel the job</button><button type="button" className="sm" onClick={() => setCancelling(false)}>Keep it</button></div>
        </form>
      )}
      {msg && <p className="mute" role="status">{msg}</p>}

      {(c.kind === 'workshop' || c.fault_found || c.resolution || ['done', 'signed'].includes(c.status)) && (
        <>
          <h3>Diagnosis and fix</h3>
          {fixEdit ? (
            <form className="sub" onSubmit={(e) => { e.preventDefault(); act(() => api('PATCH', `/api/cards/${c.id}`, { faultFound: fixEdit.found.trim() || null, resolution: fixEdit.fix.trim() || null }).then(() => setFixEdit(null)), 'Saved to the workshop bible.'); }}>
              <label htmlFor="ff">What was wrong</label><textarea id="ff" rows={2} value={fixEdit.found} onChange={(e) => setFixEdit({ ...fixEdit, found: e.target.value })} />
              <label htmlFor="fx">What fixed it</label><textarea id="fx" rows={2} value={fixEdit.fix} onChange={(e) => setFixEdit({ ...fixEdit, fix: e.target.value })} />
              <div className="actions"><button className="pri sm">Save</button><button type="button" className="sm" onClick={() => setFixEdit(null)}>Cancel</button></div>
            </form>
          ) : (
            <>
              <dl className="kv"><dt>What was wrong</dt><dd className="pre">{c.fault_found || <span className="mute">Not recorded</span>}</dd>
                <dt>What fixed it</dt><dd className="pre">{c.resolution || <span className="mute">Not recorded</span>}</dd></dl>
              {canEdit && <button className="sm" onClick={() => setFixEdit({ found: c.fault_found ?? '', fix: c.resolution ?? '' })}>{c.fault_found || c.resolution ? 'Edit' : 'Add diagnosis and fix'}</button>}
            </>
          )}
        </>
      )}
      {similar.length > 0 && !['done', 'signed'].includes(c.status) && (
        <details className="similar" open={c.kind === 'workshop'}>
          <summary><b>Similar past faults ({similar.length})</b> <span className="small mute">from the workshop bible</span></summary>
          {similar.map((h) => <Hit key={h.id} h={h} compact />)}
        </details>
      )}

      <h3>Notes</h3>
      {c.notes.length > 0 && <ul className="tl">{c.notes.map((n) => <li key={n.id}>{n.body}<small>{n.author} · {dayhm(n.written_at)}{n.internal ? ' · internal, not shown to the customer' : ''}</small></li>)}</ul>}
      {canEdit && (
        <form className="addnote" onSubmit={(e) => { e.preventDefault(); if (note.trim()) act(() => api('POST', `/api/cards/${c.id}/notes`, { body: note.trim(), internal }).then(() => setNote('')), 'Note added.'); }}>
          <textarea aria-label="Add a note" placeholder="Add a note for the technician or the file" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row2">
            <label className="check"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal (not shown to the customer)</label>
            <button className="sm" disabled={!note.trim()}>Add note</button>
          </div>
        </form>
      )}
      <h3>Parts</h3>
      {c.parts.length > 0 && (<div className="scroll"><table><thead><tr><th>Part</th><th>Qty</th><th>Added by</th><th /></tr></thead>
        <tbody>{c.parts.map((p) => <tr key={p.id}><td>{p.name}</td><td>{p.qty}{p.unit ? ` ${p.unit}` : ''}</td><td>{p.added_by_name}</td>
          <td>{canEdit && <button className="sm" aria-label={`Remove ${p.name}`} onClick={() => act(() => api('DELETE', `/api/cards/${c.id}/parts/${p.id}`), 'Part removed.')}>Remove</button>}</td></tr>)}</tbody></table></div>)}
      {canEdit && <PartPicker onAdd={(body) => act(() => api('POST', `/api/cards/${c.id}/parts`, body), 'Parts added.')} />}
      {(photos.length > 0 || canEdit) && <h3>Photos ({photos.length})</h3>}
      {photos.length > 0 && <div className="photos">{photos.map((p) => <Photo key={p.id} id={p.id} label={`${p.tag ?? 'Photo'} · ${dayhm(p.taken_at)}`} />)}</div>}
      {canEdit && (
        <div className="photoPick">
          <select aria-label="Photo type" value={photoTag || (c.kind === 'workshop' ? 'Booked in' : 'Before')} onChange={(e) => setPhotoTag(e.target.value)} style={{ width: 'auto' }}>
            {TAG_ORDER.map((t) => <option key={t}>{t}</option>)}
          </select>
          <label className="btn" htmlFor="addph">Add photos</label>
          <input id="addph" type="file" accept="image/*" capture="environment" multiple hidden onChange={async (e) => {
            const files = Array.from(e.target.files ?? []); e.target.value = '';
            const tag = photoTag || (c.kind === 'workshop' ? 'Booked in' : 'Before');
            let bad = 0;
            for (let i = 0; i < files.length; i++) { setUploading(`Uploading ${i + 1} of ${files.length}…`); await uploadPhoto(c.id, files[i], tag).catch(() => { bad++; }); }
            setUploading(''); setMsg(bad ? `${bad} photo(s) failed to upload. Try again.` : `${files.length} photo(s) added.`); refresh();
          }} />
          {uploading && <span className="mute small" role="status">{uploading}</span>}
        </div>
      )}
      {signature && (<><h3>Signed by {c.signed_by_name}</h3><div className="photos"><Photo id={signature.id} label="Customer signature" /></div></>)}

      {editing && <CardForm defaultCompany={c.company_id} edit={c} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); refresh(); onChanged(); setMsg('Saved. The phone gets the change on its next sync.'); }} />}
      <h3>Sync history</h3>
      <ul className="tl">
        {c.events.map((e) => {
          const lag = new Date(e.server_time).getTime() - new Date(e.client_time).getTime();
          const late = lag > 3 * 60000;
          return (
            <li key={e.id} className={late ? 'late' : ''}>
              {e.summary}
              <small>{dayhm(e.client_time)}</small>
              {late && <small className="late">Reached the office at {hm(e.server_time)}, {dur(lag)} later (phone was offline)</small>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
