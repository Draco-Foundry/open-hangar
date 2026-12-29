// The cart guard's question (the `cartGuard` flag, src/background.js): a Haul of more
// than one item from one of our pages waits for the pilot's yes here, on the extension's
// own page, before anything goes to RSI. The background keeps the ask in session
// storage (cartConfirm: id, site, count, qty, until); this page shows it while it's
// unanswered and in time, and writes Add or Not Now back to that same record. Web pages
// and content scripts can't reach session storage, so only this page can answer.
import { flag } from '../lib/flags.js';

const session = () => (flag('cartGuard') && chrome.storage.session) || null;
export const cart = $state({ ask: null });

let timer = null;
function show(rec) {
  clearTimeout(timer);
  const open =
    rec &&
    typeof rec === 'object' &&
    typeof rec.id === 'string' &&
    rec.answer === undefined &&
    Number.isFinite(rec.until) &&
    Date.now() < rec.until;
  cart.ask = open
    ? { id: rec.id, site: String(rec.site || ''), count: rec.count, qty: rec.qty }
    : null;
  if (open) timer = setTimeout(() => (cart.ask = null), rec.until - Date.now());
}

// Shows the waiting ask, if any, and follows it. → a function that stops following.
export function watchCart() {
  const s = session();
  if (!s) return () => {};
  s.get('cartConfirm').then(({ cartConfirm }) => show(cartConfirm));
  const changed = (c, area) => {
    if (area === 'session' && c.cartConfirm) show(c.cartConfirm.newValue);
  };
  chrome.storage.onChanged.addListener(changed);
  return () => {
    clearTimeout(timer);
    chrome.storage.onChanged.removeListener(changed);
  };
}

// Add (yes) or Not Now: written only to the ask on show, and only while it's in time.
export async function cartAnswer(yes) {
  const s = session();
  const asked = cart.ask;
  cart.ask = null;
  if (!s || !asked) return;
  const { cartConfirm: rec } = await s.get('cartConfirm');
  if (!rec || rec.id !== asked.id || rec.answer !== undefined || !(Date.now() < rec.until)) return;
  await s.set({ cartConfirm: { ...rec, answer: yes === true } });
}
