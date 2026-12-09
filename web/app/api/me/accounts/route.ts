import { detectOwners, previewAccounts } from '@/lib/accounts';
import { route, UserError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Only preview a detected book for the signed-in user. */
export const GET = route(async ({ me, req }) => {
  const owner = new URL(req.url).searchParams.get('owner')?.trim() ?? '';
  if (!owner) throw new UserError('Choose a book to preview');
  const detected = await detectOwners(me.email);
  if (!detected.owners.some((book) => book.name === owner)) throw new UserError('That book is not in your accounts', 403);
  const accounts = await previewAccounts(me.email, owner);
  return { accounts: accounts.slice(0, 100), has_more: accounts.length > 100 };
});