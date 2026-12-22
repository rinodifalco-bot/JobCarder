/** The ready-written messages to customers and suppliers. The office can change the text before sending it. */
import { showDay, today } from './format';

export interface MessageJob {
  job_no: string; company_name: string; company_phone: string | null; customer_name: string; contact_name: string | null; due_at: string | null;
  item_description: string | null; item_make: string | null; item_model: string | null; item_serial: string | null; workshop_status: string | null;
  vendor_ref: string | null; vendor_due: string | null; supplier_contact: string | null;
}

const item = (j: MessageJob) => {
  const model = [j.item_make, j.item_model].filter(Boolean).join(' ');
  return j.item_description ? `${j.item_description}${model ? ` (${model})` : ''}` : model || 'item';
};
const hello = (name: string | null) => (name?.trim() ? `Hi ${name.trim().split(/\s+/)[0]},` : 'Good day,');
const bye = (j: MessageJob, me: string) => `Regards\n${me}\n${j.company_name}${j.company_phone ? `\n${j.company_phone}` : ''}`;

/** The supplier's name is left out on purpose: the customer deals with us. */
export function customerMessage(j: MessageJob, me: string) {
  const x = item(j);
  const due = j.due_at && new Date(j.due_at) > new Date() ? ` We aim to have it ready by ${new Date(j.due_at).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long' })}.` : '';
  const back = j.vendor_due && j.vendor_due >= today() ? ` We expect it back around ${showDay(j.vendor_due)}.` : '';
  const news: Record<string, string> = {
    booked_in: `We have booked in your ${x}.${due} We will let you know how it goes.`,
    diagnosing: `We are busy finding out what is wrong with your ${x}.${due}`,
    awaiting_parts: `We are waiting for parts for your ${x}. We will let you know as soon as they arrive.`,
    in_repair: `We are busy repairing your ${x}.${due}`,
    sent_out: `Your ${x} is with a specialist for repair.${back} We are following up and will keep you posted.`,
    back_from_vendor: `Your ${x} is back from the specialist. We are checking it before we hand it over.`,
    ready: `Your ${x} is ready for collection. Please give us the job number below when you collect it.`,
  };
  return `${hello(j.contact_name)}\n\n${news[j.workshop_status ?? ''] ?? `This is an update on your ${x}.`}\n\nJob number: ${j.job_no}\n\n${bye(j, me)}`;
}

export function supplierMessage(j: MessageJob, me: string) {
  const refs = [j.vendor_ref && `Your reference: ${j.vendor_ref}`, `Our job number: ${j.job_no}`, j.item_serial && `Serial number: ${j.item_serial}`].filter(Boolean).join('\n');
  const late = j.vendor_due && j.vendor_due < today() ? ` We expected it back on ${showDay(j.vendor_due)}.` : '';
  return `${hello(j.supplier_contact)}\n\nWhat is the status of our ${item(j)}?${late} Please let us know how far it is and when it will be ready.\n\n${refs}\n\n${bye(j, me)}`;
}

/** wa.me wants the full number without + or zeros in front. Numbers without a country code are South African. Null if it can't be one. */
export function whatsappNumber(phone: string) {
  let n = phone.replace(/\(0\)/, '').replace(/\D/g, '');
  if (n.startsWith('00')) n = n.slice(2);
  else if (n.startsWith('0')) n = `27${n.slice(1)}`;
  return n.length >= 10 && n.length <= 15 && (!n.startsWith('27') || n.length === 11) ? n : null;
}
/** A South African number that isn't a cellphone. Few of those are on WhatsApp. */
export const looksLikeLandline = (n: string) => n.startsWith('27') && !/^27[678]/.test(n);
export const whatsappUrl = (n: string, text: string) => `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
export const mailUrl = (to: string, subject: string, text: string) => `mailto:${encodeURIComponent(to).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text.replace(/\n/g, '\r\n'))}`;
