// Pulsante con l'emoji scelta: un clic apre il selettore (ricerca in italiano, recenti, categorie).
import { useEffect, useRef, useState } from 'react';
import { EMOJI, firstEmoji, recentEmoji, rememberEmoji, searchEmoji, suggestEmoji } from '../lib/emoji';

export function EmojiPicker({ value, onChange, name = '', inline = false }: { value: string; onChange: (e: string) => void; name?: string; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [recent, setRecent] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setRecent(recentEmoji());
    // dentro una finestra che scorre: porta tutto il pannello in vista
    requestAnimationFrame(() => box.current?.querySelector('.ep-panel')?.scrollIntoView({ block: 'nearest' }));
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const pick = (e: string) => {
    if (e) rememberEmoji(e);
    onChange(e);
    setQ('');
    setOpen(false);
  };
  const typed = firstEmoji(q);
  const found = typed ? [typed] : searchEmoji(q);
  const hints = suggestEmoji(name);
  const grid = (list: string[]) => (
    <div className="ep-grid">
      {list.map((e) => (
        <button type="button" key={e} className={e === value ? 'on' : ''} onClick={() => pick(e)}>
          {e}
        </button>
      ))}
    </div>
  );

  return (
    <div
      className={`ep ${inline ? 'inline' : ''}`}
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation(); // Esc chiude solo il selettore, non la finestra
        setOpen(false);
      }}
    >
      <button type="button" className="ep-btn" onClick={() => setOpen((o) => !o)} title="Scegli l'emoji" aria-expanded={open}>
        <span>{value || '🔊'}</span>
        {inline && <span className="small">{value ? 'Cambia emoji' : 'Scegli un’emoji'}</span>}
      </button>
      {open && (
        <div className="ep-panel" role="dialog" aria-label="Scegli un'emoji">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              if (found[0]) pick(found[0]);
            }}
            placeholder="Cerca (es. gallina) o incolla un'emoji"
          />
          {!q.trim() && (
            <div className="ep-tabs">
              {EMOJI.map((g) => (
                <button
                  type="button"
                  key={g.id}
                  title={g.label}
                  onClick={() => {
                    const el = scroll.current?.querySelector<HTMLElement>(`[data-g="${g.id}"]`);
                    if (el && scroll.current) scroll.current.scrollTop = el.offsetTop;
                  }}
                >
                  {g.icon}
                </button>
              ))}
            </div>
          )}
          <div className="ep-scroll" ref={scroll}>
            {q.trim() ? (
              found.length ? (
                grid(found)
              ) : (
                <p className="dim small">Nessuna emoji trovata. Puoi incollarne una qui sopra.</p>
              )
            ) : (
              <>
                {hints.length > 0 && (
                  <section>
                    <h4>Adatte al nome</h4>
                    {grid(hints)}
                  </section>
                )}
                {recent.length > 0 && (
                  <section>
                    <h4>Usate di recente</h4>
                    {grid(recent)}
                  </section>
                )}
                {EMOJI.map((g) => (
                  <section key={g.id} data-g={g.id}>
                    <h4>{g.label}</h4>
                    {grid(g.list.map(([e]) => e))}
                  </section>
                ))}
              </>
            )}
          </div>
          {value && (
            <button type="button" className="link small" onClick={() => pick('')}>
              Nessuna emoji (resta 🔊)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
