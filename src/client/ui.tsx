import { memo, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Terminal } from 'lucide-react';

export function Heading({ title, description }: { title: string; description: string }) {
  return (
    <header className="page-heading">
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  );
}

export function Panel({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-heading">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export const Logs = memo(function Logs({ lines }: { lines: string[] }) {
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (body.current && follow.current) body.current.scrollTop = body.current.scrollHeight;
  }, [lines]);
  return (
    <details className="logs">
      <summary>
        <Terminal size={16} aria-hidden="true" /> บันทึกการทำงาน <span>{lines.length}</span>
      </summary>
      <div
        ref={body}
        className="log-body"
        tabIndex={0}
        onScroll={(event) => {
          const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
          follow.current = scrollHeight - clientHeight - scrollTop < 24;
        }}
      >
        {lines.length ? lines.slice(-150).join('\n') : 'ยังไม่มีบันทึก'}
      </div>
    </details>
  );
});

export function readEvent(event: Event): unknown {
  if (!(event instanceof MessageEvent)) return undefined;
  try {
    return JSON.parse(event.data);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function displayValue(value: unknown) {
  return typeof value === 'number' || (typeof value === 'string' && value) ? value : '—';
}
