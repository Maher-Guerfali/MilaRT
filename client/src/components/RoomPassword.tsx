import { useEffect, useRef, useState } from 'react';
import { api, errorStatus } from '../api';

const MIN_PASSWORD = 8;

function explain(e: unknown): string {
  switch (errorStatus(e)) {
    case 400: return `Use at least ${MIN_PASSWORD} characters.`;
    case 401: return 'This room was locked by someone else. Reload the page and enter its password.';
    case 403: return 'That password is not right.';
    case 404: return 'This room does not exist.';
    case 409: return 'The password was just changed by someone else. Reload and try again.';
    case 429: return 'Too many tries. Wait 10 minutes and try again.';
    default: return 'Could not reach the server. Try again.';
  }
}

/** Asks for the room's password. Covers the whole page until it's right. */
export function RoomLockScreen({ code, onUnlock, onLeave }: {
  code: string;
  onUnlock: () => void;
  onLeave: () => void;
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true); setErr(null);
    try {
      await api.unlockRoom(code, password);
      onUnlock();
    } catch (error) {
      setErr(explain(error));
      setBusy(false);
      inputRef.current?.select();
    }
  }

  return (
    <div className="fixed inset-0 z-[230] flex items-center justify-center p-4" style={{ background: '#F3EDE0' }}>
      <form
        onSubmit={submit}
        className="w-full max-w-sm rounded-2xl border border-ink/10 p-5"
        style={{ background: '#FDFAF5', boxShadow: '0 24px 60px rgba(26,21,16,0.18)' }}
      >
        <label htmlFor="room-password" className="block text-[15px] font-semibold text-ink">
          This room needs a password
        </label>
        <p className="text-[13px] text-ink/60 mt-1 mb-3 leading-snug break-words">
          Enter the password for “{code}”. This browser stays signed in for 30 days.
        </p>
        <input
          id="room-password"
          ref={inputRef}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); setErr(null); }}
          className="w-full h-11 px-3 rounded-xl border border-ink/15 bg-white text-[16px] text-ink outline-none focus:border-amber"
        />
        {err && <p role="alert" className="text-[13px] text-red-700 mt-2">{err}</p>}
        <div className="flex gap-2 mt-4">
          <button
            type="button"
            onClick={onLeave}
            className="flex-1 h-11 rounded-xl text-[14px] font-semibold text-ink/70 border border-ink/15 hover:bg-ink/5"
          >Back</button>
          <button
            type="submit"
            disabled={busy || !password}
            className="flex-1 h-11 rounded-xl text-[14px] font-semibold text-white disabled:opacity-50"
            style={{ background: '#B9561F' }}
          >{busy ? 'Checking…' : 'Open room'}</button>
        </div>
      </form>
    </div>
  );
}

/** Settings section: set, change or remove the room's password. */
export function RoomPasswordSettings({ code }: { code: string }) {
  const [locked, setLocked] = useState<boolean | null>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getRoom(code)
      .then((r) => { if (!cancelled) setLocked(!!r.locked); })
      .catch((e) => { if (!cancelled) setMsg({ ok: false, text: explain(e) }); });
    return () => { cancelled = true; };
  }, [code]);

  async function save(password: string | null) {
    if (password !== null && password.length < MIN_PASSWORD) {
      setMsg({ ok: false, text: `Use at least ${MIN_PASSWORD} characters.` });
      return;
    }
    setBusy(true); setMsg(null);
    try {
      const res = await api.setRoomPassword(code, password, locked ? current : undefined);
      setMsg({
        ok: true,
        text: !res.locked ? 'Password removed. Anyone with the room name can open it.'
          : locked ? 'Password changed. Everyone else has to enter the new one.'
          : 'Password set. Keep it safe: it cannot be recovered here if you forget it.',
      });
      setLocked(res.locked);
      setCurrent(''); setNext('');
    } catch (e) {
      setMsg({ ok: false, text: explain(e) });
    } finally {
      setBusy(false);
    }
  }

  const input = 'w-full rounded-md border border-ink/20 bg-paper px-3 py-2 text-[16px] sm:text-sm focus:outline-none focus:ring-2 focus:ring-amber-400';

  return (
    <section>
      <div className="text-xs uppercase tracking-wider text-ink/50 mb-2">Room password</div>
      {locked !== null && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => { e.preventDefault(); if (!busy) save(next); }}
        >
          <p className="text-sm text-ink/70 leading-snug">
            {locked
              ? 'This room is protected. People need the password to open it.'
              : 'This room is open: anyone who types its name can read and edit it.'}
          </p>
          {locked && (
            <input
              type="password" autoComplete="current-password" aria-label="Current password"
              placeholder="Current password" value={current}
              onChange={(e) => setCurrent(e.target.value)} className={input}
            />
          )}
          <input
            type="password" autoComplete="new-password" aria-label="New password"
            placeholder={`New password (at least ${MIN_PASSWORD} characters)`} value={next}
            onChange={(e) => setNext(e.target.value)} className={input}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy || !next || (locked && !current)}
              className="px-4 py-2 rounded-md text-sm font-semibold text-white disabled:opacity-50"
              style={{ background: '#B9561F' }}
            >{locked ? 'Change password' : 'Set password'}</button>
            {locked && (
              <button
                type="button"
                disabled={busy || !current}
                onClick={() => save(null)}
                className="px-4 py-2 rounded-md text-sm border border-ink/20 hover:bg-ink/5 disabled:opacity-50"
              >Remove password</button>
            )}
          </div>
        </form>
      )}
      {msg && (
        <p role="status" className={`text-sm mt-2 ${msg.ok ? 'text-green-800' : 'text-red-700'}`}>{msg.text}</p>
      )}
    </section>
  );
}
