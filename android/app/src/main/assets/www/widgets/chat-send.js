import { API, D, PANEL_HEADERS, bridge, h, haptic, icon, store, t, toast } from '../main.js';
import { dictationErrors, dictationSessions } from './dictation-session.js';

// ---------------------------------------------------------------- dictate to one Claude Code chat (session details)
// The words go to the agent's push store (chatreq.N) and the shortcut "chat-bridge" runs a script on the computer that
// types them into that chat's Terminal tab, or opens the chat in a Terminal window. Its answer comes back as chatres.N.
// Nothing is sent by speaking alone. Shown only where that shortcut is set up.

const LANGUAGE = 'answerLanguage'; // the same choice as the reply card's

function languages() {
  const seen = new Set();
  return (Array.isArray(window.__phoneboxLanguages) ? window.__phoneboxLanguages : []).map(String)
    .filter((tag) => { const lang = tag.split('-')[0].toLowerCase(); return lang && !seen.has(lang) && seen.add(lang); });
}

export function chatSection(panel, s, available) {
  const sid = String(s.id).replace(/^claude:/, '');
  if (!available || !/^[0-9a-f-]{36}$/.test(sid)) return () => {};
  const drafts = `chatDraft.${sid}`;
  const can = !!(bridge && bridge.listen && bridge.canListen && bridge.canListen());
  const mic = h('button', 'cs-mic', icon('mic'), h('span', null, 'Dictate'));
  const lang = h('button', 'cs-lang');
  const open = h('button', 'cs-open', 'Open in Terminal');
  const field = h('textarea', 'cs-text');
  field.placeholder = 'Message to this chat';
  field.value = store.get(drafts, '') || '';
  const send = h('button', 'cs-send', 'Send');
  const note = h('div', 'cs-note');
  for (const b of [mic, lang, open, send]) b.type = 'button';
  panel.append(h('div', 'chat-send', h('div', 'cs-row', mic, lang, open), h('div', 'cs-row', field, send), note));

  let alive = true, session = 0, base = '', waiting = null;
  const language = () => {
    const all = languages(), kept = store.get(LANGUAGE, '');
    return all.includes(kept) ? kept : all[0] || '';
  };
  const paint = () => {
    mic.hidden = !can;
    lang.hidden = !can || languages().length < 2;
    lang.textContent = language().split('-')[0].toUpperCase();
    mic.classList.toggle('on', session > 0);
    mic.lastChild.textContent = session ? 'Listening…' : 'Dictate';
    send.disabled = !!waiting || !field.value.trim();
    open.disabled = !!waiting;
  };
  const stop = () => {
    if (!session) return;
    const id = session;
    session = 0;
    dictationSessions.delete(id);
    bridge.cancelListening(id);
    paint();
  };
  const onSpeech = (kind, text, id) => {
    if (!alive || id !== session) return;
    if ((kind === 'partial' || kind === 'final') && text.trim()) { field.value = base + text; store.set(drafts, field.value); }
    if (kind === 'final' || kind === 'error') {
      session = 0;
      dictationSessions.delete(id);
      if (kind === 'error' && text !== 'cancelled') note.textContent = t(dictationErrors[text] || 'w.dictate.noMatch');
    }
    paint();
  };
  mic.onclick = () => {
    haptic();
    if (session) { bridge.stopListening(session); return; }
    const id = bridge.listen(language(), false) || 0;
    if (!id) return;
    session = id;
    base = field.value.trim() ? field.value.replace(/\s*$/, ' ') : '';
    note.textContent = '';
    dictationSessions.set(id, onSpeech);
    paint();
  };
  lang.onclick = () => {
    const all = languages();
    haptic();
    stop();
    store.set(LANGUAGE, all[(all.indexOf(language()) + 1) % all.length]);
    paint();
  };
  field.addEventListener('input', () => { store.set(drafts, field.value); paint(); });

  async function ask(op, text) {
    if (waiting) return;
    haptic();
    stop();
    const n = Math.floor(1 + Math.random() * 999_999);
    waiting = { n, op, text, at: Date.now() };
    note.textContent = op === 'send' ? 'Sending…' : 'Opening…';
    paint();
    try {
      const value = encodeURIComponent(JSON.stringify({ op, sid, text }));
      for (const path of [`/push/chatreq.${n}?ttl=60&value=${value}`, `/run/chat-bridge?value=${n}`]) {
        const r = await fetch(API + path, { method: 'POST', cache: 'no-store', headers: PANEL_HEADERS });
        if (!r.ok) throw new Error('HTTP ' + r.status);
      }
    } catch (e) {
      waiting = null;
      note.textContent = 'Not sent';
      toast(e?.message || t('w.offline'), 'err');
      paint();
    }
  }
  send.onclick = () => {
    if (!field.value.trim()) return;
    // the query carries it, and the agent's request line is limited
    if (encodeURIComponent(field.value).length > 6000) { note.textContent = 'Too long'; return; }
    ask('send', field.value);
  };
  open.onclick = () => ask('open', '');

  const timer = setInterval(() => {
    if (!waiting) return;
    const answer = D.push?.[`chatres.${waiting.n}`]?.data;
    if (answer) {
      const a = typeof answer === 'string' ? JSON.parse(answer) : answer;
      note.textContent = a.msg || '';
      if (a.ok && waiting.op === 'send' && field.value === waiting.text) { field.value = ''; store.set(drafts, ''); }
      waiting = null;
      paint();
    } else if (Date.now() - waiting.at > 20_000) {
      note.textContent = 'No answer from the Mac';
      waiting = null;
      paint();
    }
  }, 300);
  paint();
  return () => { alive = false; stop(); clearInterval(timer); };
}
