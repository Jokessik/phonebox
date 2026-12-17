import { API, D, PANEL_HEADERS, bridge, curPage, h, haptic, icon, pages, pushVersion, store, t, toast } from '../main.js';
import { dictationErrors, dictationSessions } from './dictation-session.js';

// ---------------------------------------------------------------- voice note to the inbox (Dictation widget, option "inbox")
// Tap the microphone, speak, read the text, tap Save. The note goes into the agent's push store under its own key
// (voicenote.<time>-<random>; the agent keeps those values on disk), then the widget runs the shortcut whose script
// files every waiting note as a markdown file in the vault's inbox and removes it from the store. Nothing is saved by
// speaking alone, and the text stays in the field (and in this phone's storage) until the agent has taken it.

const DRAFT = 'voiceNoteDraft';
const LANGUAGE = 'voiceNoteLanguage';
const ERROR_KEY = 'voiceinbox.error';
const BODY_MAX = 60_000;  // the iOS app's proxy takes request bodies up to 64 KB
const QUERY_MAX = 12_000; // the agent's request line is 16 KB
const FILE_WAIT_MS = 20_000;

/** The phone's own languages, one tag per language; the button next to the microphone steps through them. */
function languages() {
  const seen = new Set();
  return (Array.isArray(window.__phoneboxLanguages) ? window.__phoneboxLanguages : []).map(String)
    .filter((tag) => { const lang = tag.split('-')[0].toLowerCase(); return lang && !seen.has(lang) && seen.add(lang); });
}

export function createVoiceInbox(box, { o, page }) {
  box.classList.add('vn');
  const mic = h('button', 'dc-mic vn-mic', icon('mic'));
  mic.type = 'button';
  mic.setAttribute('aria-label', t('w.voiceNote.tap'));
  const lang = h('button', 'vn-lang');
  lang.type = 'button';
  const field = h('textarea', 'vn-text');
  field.placeholder = t('w.voiceNote.placeholder');
  field.setAttribute('aria-label', t('w.voiceNote.placeholder'));
  field.value = store.get(DRAFT, '') || '';
  const note = h('div', 'vn-note');
  const save = h('button', 'vn-save', t('w.voiceNote.save'));
  save.type = 'button';
  box.append(h('div', 'vn-top', mic, lang), field, h('div', 'vn-bottom', note, save));

  const fixed = String(o.language || '').trim();
  const shortcut = String(o.shortcut || 'voice-inbox');
  const can = !!(bridge && bridge.listen && bridge.canListen);
  let alive = true, session = 0, base = '', saving = false;
  let pending = null; // { key, at } of the last note handed to the agent, until the Mac has filed it
  let watch = 0;

  const say = (key, vars) => { note.textContent = key ? t(key, vars) : ''; };
  const language = () => {
    if (fixed) return fixed;
    const all = languages(), kept = store.get(LANGUAGE, '');
    return all.includes(kept) ? kept : all[0] || '';
  };
  const paint = () => {
    mic.classList.toggle('on', session > 0);
    mic.hidden = !can;
    lang.hidden = !can || !!fixed || languages().length < 2;
    lang.textContent = language().split('-')[0].toUpperCase();
    save.disabled = saving || !field.value.trim();
  };
  const keepDraft = () => store.set(DRAFT, field.value);
  const visible = () => !document.body.classList.contains('night') && pages[curPage] === page && !box.closest('.stack-item:not(.active)');

  function end(id = session) {
    if (!id || id !== session) return;
    dictationSessions.delete(id);
    session = 0;
    clearInterval(watch);
    watch = 0;
    paint();
  }
  /** Closes the microphone and leaves what is in the field. */
  function cancel() {
    if (!session) return;
    const id = session;
    end(id);
    bridge.cancelListening(id);
  }

  function onSpeech(kind, text, id) {
    if (!alive || id !== session) return;
    if ((kind === 'partial' || kind === 'final') && text.trim()) {
      field.value = base + text;
      field.scrollTop = field.scrollHeight;
      keepDraft();
    }
    if (kind === 'ready') say('w.dictate.listening');
    if (kind !== 'final' && kind !== 'error') { paint(); return; }
    end(id);
    if (kind === 'final' || text === 'cancelled') { say(field.value.trim() ? 'w.voiceNote.check' : ''); return; }
    const why = dictationErrors[text] || 'w.dictate.noMatch';
    // without a microphone or a recognizer the note can still be typed
    if (why === 'w.dictate.noMatch') say(why);
    else { say('w.voiceNote.type'); toast(t(why), 'warn'); }
  }

  mic.onclick = () => {
    if (!can || saving) return;
    haptic();
    if (session) { bridge.stopListening(session); return; }
    if (!bridge.canListen()) { say('w.voiceNote.type'); return; }
    const id = bridge.listen(language(), o.offline === true) || 0;
    if (!id) { say('w.voiceNote.type'); return; }
    session = id;
    // speaking again adds to what is already there
    base = field.value.trim() ? field.value.replace(/\s*$/, ' ') : '';
    dictationSessions.set(id, onSpeech);
    watch = setInterval(() => { if (session && !visible()) { cancel(); say(''); } }, 500);
    say('w.dictate.listening');
    paint();
  };
  lang.onclick = () => {
    const all = languages();
    if (!all.length) return;
    haptic();
    cancel();
    store.set(LANGUAGE, all[(all.indexOf(language()) + 1) % all.length]);
    paint();
  };
  field.addEventListener('input', () => { keepDraft(); paint(); });

  async function post(path, init = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    try {
      const r = await fetch(`${API}${path}`, { method: 'POST', cache: 'no-store', signal: ctl.signal, ...init,
        headers: { ...PANEL_HEADERS, ...(init.headers || {}) } });
      if (!r.ok) {
        let error = 'HTTP ' + r.status;
        try { error = (await r.json()).error || error; } catch (_) {}
        throw new Error(error);
      }
      try { return await r.json(); } catch (_) { return {}; }
    } finally { clearTimeout(timer); }
  }

  /** True when the agent holds exactly this note under the key (a transport that dropped the body would leave null),
   * or no longer holds it because the Mac has filed it already. */
  async function stored(key, value, text) {
    const r = await fetch(`${API}/push`, { cache: 'no-store', headers: PANEL_HEADERS });
    if (!r.ok) return false;
    const item = (await r.json())?.items?.[key];
    if (!item) return true;
    let d = item.data;
    if (typeof d === 'string') { if (d === value) return true; try { d = JSON.parse(d); } catch (_) { return false; } }
    return !!d && typeof d === 'object' && d.text === text;
  }

  save.onclick = async () => {
    const text = field.value;
    if (saving || !text.trim()) return;
    haptic();
    cancel();
    const now = Date.now();
    const key = `voicenote.${now}-${Math.random().toString(36).slice(2, 8)}`;
    const value = JSON.stringify({ text, at: now, lang: language() });
    // in the query, the way every panel request travels (the agent keeps it as text, which the script reads as JSON);
    // only a note too long for the agent's request line goes as a body, which the iOS app's transport carries
    const inQuery = '?value=' + encodeURIComponent(value);
    const viaBody = inQuery.length > QUERY_MAX && window.__phoneboxIOS === true;
    const query = viaBody ? '' : inQuery;
    if (viaBody ? new TextEncoder().encode(value).length > BODY_MAX : query.length > QUERY_MAX) {
      say('w.voiceNote.tooLong');
      return;
    }
    saving = true;
    paint();
    say('w.voiceNote.saving');
    let answer;
    try {
      answer = await post(`/push/${key}${query}`, viaBody ? { body: value, headers: { 'Content-Type': 'application/json' } } : {});
      if (!(await stored(key, value, text))) throw new Error(t('w.voiceNote.notSaved'));
    } catch (e) {
      saving = false;
      if (alive) { say('w.voiceNote.notSaved'); paint(); toast(e?.message || t('w.offline'), 'err'); }
      return; // the text stays in the field and in the draft
    }
    saving = false;
    pending = { key, at: Date.now(), version: typeof answer?.version === 'number' ? answer.version : null };
    // only what was saved leaves the field: words added while it was on its way stay
    if (field.value === text) field.value = '';
    keepDraft();
    if (!alive) return;
    say('w.voiceNote.filing');
    paint();
    // the note is safe on the computer now; filing it is the script's job, and a failed run leaves it queued
    post(`/run/${encodeURIComponent(shortcut)}`).catch(() => {});
  };

  // notes left waiting (the vault could not be written, the computer was asleep) get another run when the card is
  // shown again, without waiting for the next save
  let kicked = false;
  function check() {
    if (!kicked && !pending && D.push && Object.keys(D.push).some((k) => k.startsWith('voicenote.'))) {
      kicked = true;
      post(`/run/${encodeURIComponent(shortcut)}`).catch(() => {});
    }
    if (!pending) return;
    // filed: the panel's copy of the store is at least as new as the save, and the note is no longer in it
    const current = pending.version === null || (pushVersion !== null && pushVersion >= pending.version);
    if (current && !D.push?.[pending.key]) { pending = null; say('w.voiceNote.filed'); return; }
    const age = Date.now() - pending.at;
    if (age > FILE_WAIT_MS || (age > 3000 && D.push?.[ERROR_KEY])) say('w.voiceNote.waiting');
  }

  if (!can) say('w.voiceNote.type');
  paint();

  return {
    update() {
      if (session && !visible()) { cancel(); say(''); }
      check();
    },
    destroy() {
      alive = false;
      cancel();
    },
  };
}
