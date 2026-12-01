/**
 * PIN entry: on-screen keypad for touch screens, and the physical keyboard (digits,
 * Backspace, Enter) whenever the pad is showing, wherever the focus is (except in a text
 * box). Submits automatically at 6 digits, or with Enter / OK from 4.
 */
import { useState, useEffect, useRef } from 'preact/hooks';
import { t } from '../i18n/index.js';
import { Button } from '../components/ui.jsx';

const MIN = 4;
const MAX = 6;

export function PinPad({ label, busy, onSubmit }) {
  const [pin, setPinState] = useState('');
  const pinRef = useRef('');
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const setPin = (v) => {
    pinRef.current = v;
    setPinState(v);
  };

  const submit = async (value) => {
    if (value.length < MIN || busyRef.current) return;
    try {
      await onSubmit(value);
    } finally {
      setPin('');
    }
  };
  const press = (d) => {
    if (busyRef.current) return;
    const next = (pinRef.current + d).slice(0, MAX);
    setPin(next);
    if (next.length === MAX) void submit(next);
  };
  const back = () => setPin(pinRef.current.slice(0, -1));

  useEffect(() => {
    const onKey = (e) => {
      const el = e.target;
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.tagName === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') back();
      else if (e.key === 'Enter') void submit(pinRef.current);
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div aria-label={label} role="group">
      <p style={{ textAlign: 'center', margin: '0 0 0.25rem' }}>{label}</p>
      <div class="pin-dots" aria-live="polite" aria-label={t('pin.digits', { count: pin.length })}>
        {Array.from({ length: MAX }, (_, i) => (
          <span key={i} class={i < pin.length ? 'on' : ''} />
        ))}
      </div>
      <div class="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <Button key={d} class="secondary" onClick={() => press(d)} disabled={busy}>
            {d}
          </Button>
        ))}
        <Button class="ghost" onClick={back} disabled={busy || !pin}>
          {t('pin.delete')}
        </Button>
        <Button class="secondary" onClick={() => press('0')} disabled={busy}>
          0
        </Button>
        <Button onClick={() => submit(pinRef.current)} busy={busy} disabled={pin.length < MIN}>
          {t('pin.ok')}
        </Button>
      </div>
    </div>
  );
}
