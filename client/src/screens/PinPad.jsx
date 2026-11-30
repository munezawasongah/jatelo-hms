/**
 * PIN entry: on-screen keypad for touch screens, and the physical keyboard (digits,
 * Backspace, Enter). Submits automatically at 6 digits, or with Enter / OK from 4.
 */
import { useState, useEffect, useRef } from 'preact/hooks';
import { t } from '../i18n/index.js';
import { Button } from '../components/ui.jsx';

const MIN = 4;
const MAX = 6;

export function PinPad({ label, busy, onSubmit }) {
  const [pin, setPin] = useState('');
  const ref = useRef(null);

  const submit = async (value) => {
    if (value.length < MIN || busy) return;
    try {
      await onSubmit(value);
    } finally {
      setPin('');
    }
  };
  const press = (d) => {
    if (busy) return;
    const next = (pin + d).slice(0, MAX);
    setPin(next);
    if (next.length === MAX) void submit(next);
  };

  useEffect(() => ref.current?.focus(), []);

  const onKey = (e) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') setPin(pin.slice(0, -1));
    else if (e.key === 'Enter') void submit(pin);
    else return;
    e.preventDefault();
  };

  return (
    <div ref={ref} tabIndex={0} onKeyDown={onKey} aria-label={label} role="group">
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
        <Button class="ghost" onClick={() => setPin(pin.slice(0, -1))} disabled={busy || !pin}>
          {t('pin.delete')}
        </Button>
        <Button class="secondary" onClick={() => press('0')} disabled={busy}>
          0
        </Button>
        <Button onClick={() => submit(pin)} busy={busy} disabled={pin.length < MIN}>
          {t('pin.ok')}
        </Button>
      </div>
    </div>
  );
}
