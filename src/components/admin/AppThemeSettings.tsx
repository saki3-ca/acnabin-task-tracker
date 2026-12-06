import React, { useEffect, useState } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { useAppTheme } from '../../context/ThemeContext';
import { AppTheme } from '../../services/appThemeService';

/** Admin: the firm theme everyone sees, and whether staff may pick their own Light/Dark look. */
export const AppThemeSettings: React.FC = () => {
  const { theme, defaultTheme, choiceEnabled, saveTheme, saveChoiceEnabled } = useAppTheme();
  const isGlass = theme === 'glass';
  const [firmTheme, setFirmTheme] = useState<AppTheme>(defaultTheme);
  const [allowChoice, setAllowChoice] = useState<boolean>(choiceEnabled);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // follow the saved values when they load or change elsewhere
  useEffect(() => { setFirmTheme(defaultTheme); }, [defaultTheme]);
  useEffect(() => { setAllowChoice(choiceEnabled); }, [choiceEnabled]);

  const dirty = firmTheme !== defaultTheme || allowChoice !== choiceEnabled;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      if (firmTheme !== defaultTheme) await saveTheme(firmTheme);
      if (allowChoice !== choiceEnabled) await saveChoiceEnabled(allowChoice);
      setMsg({ ok: true, text: 'Saved. People see the change within a minute.' });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || 'Could not save.' });
    } finally {
      setBusy(false);
    }
  };

  const turnOff = () => { setFirmTheme('classic'); setAllowChoice(false); };

  const ink = isGlass ? '#FFFFFF' : 'var(--navy)';
  const soft = isGlass ? 'rgba(255, 255, 255, 0.75)' : 'var(--ink-soft)';
  const pill = (active: boolean): React.CSSProperties => ({
    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 16px', fontSize: '13px', fontWeight: 700, borderRadius: '20px', cursor: 'pointer',
    border: '1px solid ' + (active ? 'var(--maroon, #800000)' : (isGlass ? 'rgba(255, 255, 255, 0.20)' : 'var(--line)')),
    background: active ? 'var(--maroon, #800000)' : 'var(--ui-surface)',
    color: active ? '#fff' : (isGlass ? '#ffffff' : 'var(--ink)')
  });

  return (
    <div className="table-card" style={{ padding: '20px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ fontSize: '16px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '8px', color: ink, margin: 0 }}>
          <Palette size={18} /> App Theme
        </h3>
        <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '10px', background: 'var(--ui-table-row-hover)', color: choiceEnabled ? '#166534' : '#B91C1C' }}>
          {choiceEnabled ? 'Staff choose their own' : `Locked to ${defaultTheme === 'glass' ? 'Dark' : 'Light'} for everyone`}
        </span>
      </div>
      <p style={{ fontSize: '12px', color: soft, marginTop: '6px', marginBottom: '16px' }}>
        Turn off the theme menu to make everyone see the firm theme. The Theme settings button in My Profile is hidden while it is off.
      </p>

      <div style={{ display: 'grid', gap: 16 }}>
        <div>
          <div style={{ fontSize: '12px', fontWeight: 700, color: ink, marginBottom: 8 }}>Firm theme</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={pill(firmTheme === 'classic')} onClick={() => setFirmTheme('classic')}><Sun size={14} /> Light</button>
            <button type="button" style={pill(firmTheme === 'glass')} onClick={() => setFirmTheme('glass')}><Moon size={14} /> Dark</button>
          </div>
        </div>

        <div>
          <div style={{ fontSize: '12px', fontWeight: 700, color: ink, marginBottom: 8 }}>Let staff pick their own theme</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" style={pill(allowChoice)} onClick={() => setAllowChoice(true)}>On</button>
            <button type="button" style={pill(!allowChoice)} onClick={() => setAllowChoice(false)}>Off</button>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 18 }}>
        <button className="btn btn-teal btn-sm" onClick={save} disabled={busy || !dirty}>
          <Check size={14} /> {busy ? 'Saving…' : 'Save'}
        </button>
        <button className="btn btn-secondary btn-sm" onClick={turnOff} disabled={busy || (firmTheme === 'classic' && !allowChoice)}>
          Turn theme off for everyone (Light only)
        </button>
        {msg && <span style={{ fontSize: '12px', fontWeight: 600, color: msg.ok ? '#166534' : '#B91C1C' }}>{msg.text}</span>}
      </div>
    </div>
  );
};
