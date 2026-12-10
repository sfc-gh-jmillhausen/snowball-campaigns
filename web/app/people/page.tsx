import { redirect } from 'next/navigation';

/** People became Contacts; the per-account org chart stays at /people/[account]. */
export default function People() {
  redirect('/contacts');
}
