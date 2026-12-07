import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, BookOpen, Layers3, MapPin, Ticket, Waves } from 'lucide-react';
import { Queue, useQueue } from './queue';
import { Guide } from './guide';
import { Booking, Zones } from './ticket';
import { isRecord } from './ui';
import './styles.css';

const pages = {
  queue: { label: 'จัดการคิว', icon: Layers3 },
  zones: { label: 'ตรวจสอบที่นั่ง', icon: MapPin },
  booking: { label: 'จองบัตร', icon: Ticket },
  guide: { label: 'วิธีใช้งาน', icon: BookOpen },
};
type Page = keyof typeof pages;
const navigation: Page[] = ['queue', 'zones', 'booking', 'guide'];

function CdpStatus() {
  const [status, setStatus] = useState({ ready: false, message: 'กำลังตรวจสอบ CDP' });
  const [pending, setPending] = useState(false);
  const check = useCallback(async (method: 'GET' | 'POST', signal?: AbortSignal) => {
    setPending(true);
    try {
      const response = await fetch(method === 'POST' ? '/api/cdp/start' : '/api/cdp', { method, signal });
      const result: unknown = await response.json();
      if (!isRecord(result) || typeof result.ready !== 'boolean' || typeof result.message !== 'string')
        throw new Error('Invalid CDP response');
      if (!signal?.aborted) setStatus({ ready: result.ready, message: result.message });
    } catch {
      if (!signal?.aborted) setStatus({ ready: false, message: 'ตรวจสอบสถานะ CDP ไม่สำเร็จ' });
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void check('GET', controller.signal);
    return () => controller.abort();
  }, [check]);

  return (
    <div className="cdp-bar">
      <span className="connection" role="status">
        <span className={status.ready ? 'dot online' : 'dot'} />
        {status.message}
      </span>
      <div className="button-group">
        {!status.ready && (
          <button className="button subtle" disabled={pending} onClick={() => void check('POST')}>
            เริ่ม CDP
          </button>
        )}
        <button className="button subtle" disabled={pending} onClick={() => void check('GET')}>
          ตรวจสอบ CDP
        </button>
      </div>
    </div>
  );
}

function App() {
  const [page, setPage] = useState<Page>('queue');
  const queue = useQueue();
  return (
    <div className="app">
      <a className="skip" href="#main">
        ข้ามไปยังเนื้อหา
      </a>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Waves size={22} aria-hidden="true" />
          </div>
          <div>
            <strong>ARIRANG</strong>
            <small>ศูนย์จัดการบัตร</small>
          </div>
        </div>
        <nav aria-label="เมนูหลัก">
          {navigation.map((key) => {
            const { label, icon: Icon } = pages[key];
            return (
              <button
                key={key}
                className="nav-item"
                aria-current={page === key ? 'page' : undefined}
                onClick={() => setPage(key)}
              >
                <Icon size={18} aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <Activity size={15} aria-hidden="true" /> ThaiTicketMajor
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span>{pages[page].label}</span>
          <span className="connection" role="status">
            <span className={queue.connected ? 'dot online' : 'dot'} />
            {queue.connected ? 'เชื่อมต่อแล้ว' : 'กำลังเชื่อมต่อ'}
          </span>
        </header>
        <main id="main" tabIndex={-1}>
          <CdpStatus />
          <div hidden={page !== 'queue'}>
            <Queue model={queue} />
          </div>
          <div hidden={page !== 'zones'}>
            <Zones />
          </div>
          <div hidden={page !== 'booking'}>
            <Booking />
          </div>
          {page === 'guide' && <Guide />} 
        </main>
      </div>
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing dashboard root');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
