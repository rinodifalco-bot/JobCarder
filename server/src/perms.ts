import type { preHandlerHookHandler } from 'fastify';
import type { Role } from './jobs.js';

/** What each person may do in the office app. Technicians and drivers only use the phone app. */

export const PERMISSIONS = {
  'cards.create': 'Create job cards and book in workshop items',
  'cards.edit': 'Edit job cards, add notes, parts and photos',
  'cards.send': 'Send and reassign job cards to technicians',
  'cards.cancel': 'Cancel job cards',
  'cards.delete': 'Delete job cards',
  'workshop.manage': 'Change workshop status, send items out, hand over to customers',
  'customers.edit': 'Add and edit customers, sites and contacts',
  'parts.edit': 'Edit the parts catalogue and job kits',
  'stock.manage': 'Count, receive and correct stock, print barcodes',
  'costing.edit': 'Fill in costing (labour and prices) and send to accounts',
  'accounts.capture': 'Mark costings as captured in Omnibooks',
  'reports.view': 'See reports',
  'settings.manage': 'Change settings, dropdown lists and labour rates',
  'users.manage': 'Add people and change what they can do',
  'audit.view': 'See the audit log',
} as const;
export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** Used when a person has no custom list. */
export const ROLE_DEFAULTS: Record<Role, Permission[]> = {
  admin: ALL_PERMISSIONS,
  office: ALL_PERMISSIONS.filter((p) => !['cards.delete', 'settings.manage', 'users.manage', 'audit.view', 'accounts.capture', 'stock.manage'].includes(p)),
  tech: [],
  driver: [],
};

/** Ready-made sets offered when adding a person. */
export const PRESETS: { name: string; role: 'admin' | 'office'; permissions: Permission[] }[] = [
  { name: 'Administrator', role: 'admin', permissions: ALL_PERMISSIONS },
  { name: 'Office manager', role: 'office', permissions: ROLE_DEFAULTS.office },
  { name: 'Capturer', role: 'office', permissions: ['cards.create', 'cards.edit', 'cards.send', 'customers.edit', 'workshop.manage'] },
  { name: 'Accounts', role: 'office', permissions: ['costing.edit', 'accounts.capture', 'reports.view'] },
  { name: 'Storeroom', role: 'office', permissions: ['stock.manage'] },
  { name: 'View only', role: 'office', permissions: [] },
];

export function effective(role: Role, custom: string[] | null): Permission[] {
  if (role === 'admin') return ALL_PERMISSIONS; // admins can always do everything, so nobody locks themselves out
  if (role === 'tech' || role === 'driver') return [];
  if (!custom) return ROLE_DEFAULTS[role];
  return custom.filter((p): p is Permission => p in PERMISSIONS);
}

/** Route guards handed to each module. */
export interface Guards {
  anyone: preHandlerHookHandler;
  /** Everyone except drivers, who only see their own deliveries. */
  crew: preHandlerHookHandler;
  office: preHandlerHookHandler;
  can: (perm: Permission) => preHandlerHookHandler;
  /** Allowed if the person has any one of these. */
  canAny: (...perms: Permission[]) => preHandlerHookHandler;
}
