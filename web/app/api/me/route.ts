import { bookSummary, detectOwners, searchOwners } from '@/lib/accounts';
import { isAdmin, markSeen } from '@/lib/admin';
import { body, route, UserError } from '@/lib/api';
import { allowedBooks, myRequests, requestBook } from '@/lib/book-requests';
import { splitBook } from '@/lib/book-rules';
import { getProfile, heartbeat, saveProfile, type Profile } from '@/lib/db';
import { clampLimits, DEFAULT_ADDRESS, DEFAULT_TESTS, LIMITS, OPTIONAL_TESTS } from '@/lib/limits';

export const dynamic = 'force-dynamic';

/** Who you are, what we detected, and whether your sender is connected. `?lite` is just you and your
 * profile: the page frame only needs that to route, and it skips the slow account lookups. */
export const GET = route(async ({ me, profile: saved, req }) => {
  // Test mode (welcome flow on every load) is for admins only; anyone else who had it on before is ignored.
  if (saved?.test_onboarding && !isAdmin(me.email)) saved = { ...saved, test_onboarding: false };
  if (saved) markSeen(me.email);
  if (new URL(req.url).searchParams.has('lite')) return { me, profile: saved };
  let profile = saved;
  const [detected, requests, sender] = await Promise.all([detectOwners(me.email), myRequests(me.email), heartbeat(me.email)]);
  // The first time someone shows up as a manager or overlay (already signed up), add their team's books
  // once. The role is saved with them, so books they remove later stay removed.
  if (profile && (detected.role === 'Manager' || detected.role === 'Overlay') && profile.role !== detected.role) {
    const team = detected.owners.filter((o) => o.how === 'team').map((o) => o.name);
    profile = { ...profile, role: detected.role, book: [...new Set([...profile.book, ...team])] };
    await saveProfile(profile);
  }
  const book = profile?.book?.length ? await bookSummary(profile.book) : [];
  const detectedNames = new Set(detected.owners.map((o) => o.name));
  const approved = new Set(requests.filter((r) => r.state === 'APPROVED').map((r) => r.owner_name));
  return {
    me, profile, detected, requests, admin: isAdmin(me.email),
    book: book.map((b) => ({ ...b, how: detectedNames.has(b.name) ? detected.owners.find((o) => o.name === b.name)!.how : approved.has(b.name) ? 'approved' : 'added' })),
    sender,
  };
});

type Patch = Partial<Pick<Profile, 'first_name' | 'intro' | 'book' | 'limits' | 'required_tests' | 'timezone' | 'test_onboarding'>> & { onboarded?: boolean };

export const PUT = route(async ({ me, profile, req }) => {
  const patch = await body<Patch>(req);
  const detected = profile ? null : await detectOwners(me.email);
  const p: Profile = profile ?? {
    email: me.email, login: me.login, name: me.name, first_name: me.name.split(' ')[0], intro: '',
    timezone: 'America/Los_Angeles', role: detected?.role ?? null, book: detected?.owners.map((o) => o.name) ?? [],
    limits: clampLimits({}), required_tests: DEFAULT_TESTS, onboarded_at: null, footer_address: DEFAULT_ADDRESS, test_onboarding: false, signature: null,
  };
  p.login = me.login;
  p.name = me.name;
  if (patch.first_name !== undefined) p.first_name = String(patch.first_name).trim().slice(0, 40);
  if (patch.intro !== undefined) p.intro = String(patch.intro).slice(0, 400);
  if (patch.timezone !== undefined) p.timezone = String(patch.timezone);
  let requested: string[] = [];
  if (patch.book !== undefined) {
    // Only your own books go straight in (and any already saved). Anyone else's is a request to that AE.
    const { keep: book, ask } = splitBook(patch.book, await allowedBooks(me.email), profile?.book ?? []);
    requested = ask;
    for (const owner of ask) await requestBook(me, owner);
    const waiting = (await myRequests(me.email)).some((r) => r.state === 'PENDING');
    if (!book.length && !waiting) throw new UserError('Keep at least one book');
    p.book = book;
  }
  if (patch.limits !== undefined) {
    if (!patch.limits || typeof patch.limits !== 'object' || Array.isArray(patch.limits)) throw new UserError('Check your sending limits');
    for (const [key, value] of Object.entries(patch.limits)) {
      const rule = LIMITS[key as keyof typeof LIMITS];
      if (!rule || typeof value !== 'number' || !Number.isInteger(value)
          || (rule.floor !== null && value < rule.floor)
          || (rule.ceiling !== null && value > rule.ceiling)) {
        throw new UserError(`Choose a valid value for ${key}`);
      }
    }
    p.limits = clampLimits({ ...p.limits, ...patch.limits });
  }
  if (patch.required_tests !== undefined)
    p.required_tests = ['lint', ...patch.required_tests.filter((t) => (OPTIONAL_TESTS as readonly string[]).includes(t))];
  // Testing aid for the people who run Snowball (Settings > Admin).
  if (patch.test_onboarding !== undefined && isAdmin(me.email)) p.test_onboarding = !!patch.test_onboarding;
  if (patch.onboarded) p.onboarded_at = p.onboarded_at ?? new Date().toISOString();
  if (!p.role) p.role = (detected ?? (await detectOwners(me.email))).role;
  await saveProfile(p);
  return { profile: await getProfile(me.email), requested };
});

export const POST = route(async ({ req }) => {
  const { q: term } = await body<{ q: string }>(req);
  return { owners: await searchOwners(String(term ?? '')) };
});
