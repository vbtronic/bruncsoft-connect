import { randomBytes } from 'crypto';

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function slugify(name) {
  const base = String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  return base || 'item';
}

// Ensure a slug is unique within a table by appending a short random suffix.
// `table` is an internal constant, never user input.
export function uniqueSlug(db, table, base) {
  let slug = base;
  for (let i = 0; i < 5; i++) {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE slug = ?`).get(slug)) return slug;
    slug = `${base}-${randomBytes(2).toString('hex')}`;
  }
  return `${base}-${randomBytes(4).toString('hex')}`;
}
