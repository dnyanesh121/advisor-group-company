'use strict';

/**
 * Reference data from MySQL Migration Design V3.3 §3.6.
 * Shipped as a migration (not an ad-hoc seed) so every environment gets the
 * same approved values exactly once. Business names must equal the frontend
 * form values (AS4): exact, case-sensitive.
 */

const BUSINESSES = Object.freeze([
  { slug: 'group-of-companies', name: 'Group of Companies', sort_order: 1 }, // C1
  { slug: 'insurance', name: 'Insurance', sort_order: 2 },
  { slug: 'mutual-funds', name: 'Mutual Funds', sort_order: 3 },
  { slug: 'loans', name: 'Loans', sort_order: 4 },
  { slug: 'real-estate', name: 'Real Estate', sort_order: 5 },
  { slug: 'web-digital', name: 'Web and Digital', sort_order: 6 },
]);

const ENQUIRY_STATUSES = Object.freeze([
  { id: 1, code: 'new', label: 'New', is_terminal: false, sort_order: 1 }, // D2
  { id: 2, code: 'in_progress', label: 'In progress', is_terminal: false, sort_order: 2 },
  { id: 3, code: 'closed', label: 'Closed', is_terminal: true, sort_order: 3 },
  { id: 4, code: 'spam', label: 'Spam', is_terminal: true, sort_order: 4 },
]);

const ROLES = Object.freeze([
  { id: 1, code: 'super_admin', name: 'Super Admin' }, // D1
  { id: 2, code: 'admin', name: 'Admin' },
  { id: 3, code: 'viewer', name: 'Viewer' },
]);

const PERMISSIONS = Object.freeze([
  { id: 1, code: 'enquiries.read', description: 'View enquiries and notes' },
  { id: 2, code: 'enquiries.update', description: 'Change status/assignee, add notes, request SMS retry' },
  { id: 3, code: 'enquiries.delete', description: 'Soft-delete enquiries' },
  { id: 4, code: 'enquiries.export', description: 'Export enquiries to CSV' },
  { id: 5, code: 'enquiries.classify', description: 'Set or change an enquiry business, handle Unassigned' },
  { id: 6, code: 'users.manage', description: 'Manage admin users and company grants' },
  { id: 7, code: 'businesses.manage', description: 'Manage businesses' },
  { id: 8, code: 'audit.read', description: 'View audit logs' },
]);

const ROLE_PERMISSIONS = Object.freeze([
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((p) => ({ role_id: 1, permission_id: p })), // super_admin
  ...[1, 2, 4].map((p) => ({ role_id: 2, permission_id: p })), // admin
  { role_id: 3, permission_id: 1 }, // viewer
]);

exports.up = async function up(knex) {
  await knex('businesses').insert(BUSINESSES);
  await knex('enquiry_statuses').insert(ENQUIRY_STATUSES);
  await knex('roles').insert(ROLES);
  await knex('permissions').insert(PERMISSIONS);
  await knex('role_permissions').insert(ROLE_PERMISSIONS);
};

exports.down = async function down(knex) {
  // Development/test only. Foreign keys make this fail if real data references these rows.
  await knex('role_permissions').del();
  await knex('permissions').del();
  await knex('roles').del();
  await knex('enquiry_statuses').del();
  await knex('businesses').whereIn('slug', BUSINESSES.map((b) => b.slug)).del();
};

Object.assign(exports, { BUSINESSES, ENQUIRY_STATUSES, ROLES, PERMISSIONS, ROLE_PERMISSIONS });
