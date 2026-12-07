import { useEffect, useRef, useState } from 'react';
import { Search, Square, Ticket } from 'lucide-react';
import { displayValue, Field, Heading, isRecord, Logs, Panel, readEvent } from './ui';

type Round = { round: string; total: number; avail: unknown[] };
const zonePlaceholder = 'https://booking.thaiticketmajor.com/booking/3m/zones.php?query=…';
function useTicketStream() {
  const stream = useRef<EventSource | null>(null);
  const buffered = useRef<string[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const lastLine = useRef('');
  const [logs, setLogs] = useState<string[]>([]);
  const [status, setStatus] = useState('พร้อม');
  const [busy, setBusy] = useState(false);

  function flush() {
    const batch = buffered.current;
    buffered.current = [];
    clearTimeout(timer.current);
    timer.current = undefined;
    if (batch.length) setLogs((previous) => [...previous, ...batch].slice(-200));
  }

  function append(line: string) {
    if (!line || line === lastLine.current) return;
    lastLine.current = line;
    buffered.current.push(line);
    timer.current ??= window.setTimeout(flush, 100);
  }

  function finish(message: string) {
    stream.current?.close();
    stream.current = null;
    flush();
    setBusy(false);
    setStatus(message);
  }

  function start(url: string, message: string) {
    stream.current?.close();
    clearTimeout(timer.current);
    timer.current = undefined;
    buffered.current = [];
    lastLine.current = '';
    setLogs([]);
    setBusy(true);
    setStatus(message);
    const source = new EventSource(url);
    stream.current = source;
    source.addEventListener('error', (event) => {
      const data = readEvent(event);
      finish(isRecord(data) && typeof data.message === 'string' ? data.message : 'การเชื่อมต่อสิ้นสุดก่อนงานเสร็จ');
    });
    return source;
  }

  useEffect(
    () => () => {
      stream.current?.close();
      clearTimeout(timer.current);
    },
    [],
  );

  return { append, start, finish, busy, logs, status, setStatus };
}

export function Booking() {
  const { append, start, finish, busy, logs, status, setStatus } = useTicketStream();
  return (
    <>
      <Heading title="จองบัตร" description="ระบุโซนและชื่อบนบัตร แล้วติดตามการจองจากหน้านี้" />
      <Panel title="ข้อมูลการจอง">
        <form
          className="ticket-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const data = new FormData(event.currentTarget);
            const watch = data.has('watch');
            const params = new URLSearchParams({ watch: watch ? '1' : '0' });
            for (const key of ['url', 'zones', 'name', 'except', 'tabs'])
              params.set(key, String(data.get(key)).trim());
            const source = start(`/book?${params}`, watch ? 'กำลังค้นหาที่นั่งซ้ำจนกว่าจะเจอ' : 'กำลังค้นหาที่นั่ง');
            source.onmessage = (event) => {
              const line = readEvent(event);
              if (typeof line !== 'string') return;
              if (line.includes('ยังไม่เจอ')) setStatus(watch ? 'ยังไม่เจอที่นั่ง กำลังตรวจสอบอีกครั้ง' : 'ยังไม่เจอที่นั่ง');
              if (line.includes('→') && line.includes('seats)')) setStatus('พบที่นั่งแล้ว กำลังเข้าสู่หน้าจอง');
              if (line.includes('✓')) setStatus('ไปหน้า checkout แล้ว');
              if (line.includes('Retry:')) setStatus(line);
              append(line);
            };
            source.addEventListener('done', (event) => {
              const data = readEvent(event);
              finish(
                isRecord(data) && typeof data.code === 'number' && data.code !== 0
                  ? `งานจบด้วยรหัส ${data.code}`
                  : 'งานจองเสร็จสิ้น',
              );
            });
          }}
        >
          <Field label="ลิงก์หน้าจอง">
            <input name="url" type="url" placeholder={zonePlaceholder} required />
          </Field>
          <div className="form-columns">
            <Field label="โซนที่ต้องการ">
              <input name="zones" placeholder="E2P,E2Q หรือ E1D:E1G" aria-describedby="zone-hint" />
              <small id="zone-hint">เว้นว่างเพื่อเช็คทุกโซน</small>
            </Field>
            <Field label="ชื่อบนบัตรลำดับที่ 1">
              <input name="name" placeholder="Somchai Jaidee" autoComplete="off" />
            </Field>
          </div>
          <Field label="จำนวนแท็บจองพร้อมกัน">
            <select name="tabs" defaultValue="1" disabled={busy}>
              {Array.from({ length: 10 }, (_, i) => <option key={i+1} value={i+1}>{i+1} แท็บ</option>)}
            </select>
            <small>แต่ละแท็บใช้ข้อมูลเดียวกันและส่งจองได้แยกกัน</small>
          </Field>
          <Field label="โซนที่ยกเว้น">
            <input name="except" placeholder="เว้นว่างหากไม่ยกเว้นโซน" />
          </Field>
          <label className="check">
            <input name="watch" type="checkbox" defaultChecked disabled={busy} /> ลองซ้ำ (Retry) เมื่อที่นั่งถูกแย่งหรือหน้าจองค้าง
          </label>
          <small>หากส่งจองแล้วแต่ยังไม่ถึงหน้าชำระเงิน การลองซ้ำอาจเกิดรายการจองซ้ำได้</small>
          <div className="button-group">
            <button className="button primary" disabled={busy}>
              <Ticket size={17} aria-hidden="true" /> เริ่มจอง
            </button>
            {busy && (
              <button
                type="button"
                className="button subtle"
                onClick={() => {
                  append('หยุดโดยผู้ใช้');
                  finish('หยุดแล้ว');
                }}
              >
                <Square size={15} aria-hidden="true" /> หยุดจอง
              </button>
            )}
          </div>
        </form>
        <div className="ticket-status" role="status">
          <span className={busy ? 'dot online' : 'dot'} />
          {status}
        </div>
        <Logs lines={logs} />
      </Panel>
    </>
  );
}

export function Zones() {
  const { append, start, finish, busy, logs, status, setStatus } = useTicketStream();
  const [rounds, setRounds] = useState<Round[]>([]);
  return (
    <>
      <Heading title="ตรวจสอบที่นั่ง" description="ดูจำนวนที่นั่งว่างแยกตามรอบและโซนจากลิงก์หน้าจอง" />
      <Panel title="ค้นหาที่นั่งว่าง">
        <form
          className="zone-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const data = new FormData(event.currentTarget);
            const params = new URLSearchParams({ url: String(data.get('url')).trim() });
            setRounds([]);
            const source = start(`/check-avail?${params}`, 'กำลังตรวจสอบที่นั่ง');
            source.addEventListener('log', (event) => {
              const data = readEvent(event);
              if (!isRecord(data) || typeof data.msg !== 'string') return;
              append(`${typeof data.ts === 'string' ? data.ts + ' ' : ''}${data.msg}`);
              if (data.msg.startsWith('Error:')) finish(data.msg);
            });
            source.addEventListener('round', (event) => {
              const data = readEvent(event);
              if (
                !isRecord(data) ||
                typeof data.round !== 'string' ||
                typeof data.total !== 'number' ||
                !Array.isArray(data.avail)
              )
                return;
              const { round, total, avail } = data;
              setRounds((previous) => [...previous, { round, total, avail }]);
              setStatus(`ตรวจสอบแล้ว · ${round}`);
              if (typeof data.msg === 'string') append(data.msg);
            });
            source.addEventListener('done', (event) => {
              const data = readEvent(event);
              finish(
                isRecord(data) && Array.isArray(data.results) && !data.results.length
                  ? 'ไม่พบรอบการแสดง'
                  : 'ตรวจสอบเสร็จแล้ว',
              );
            });
          }}
        >
          <Field label="ลิงก์หน้าโซน">
            <input name="url" type="url" placeholder={zonePlaceholder} required />
          </Field>
          <button className="button primary" disabled={busy}>
            <Search size={17} aria-hidden="true" /> ตรวจสอบที่นั่ง
          </button>
        </form>
        <div className="ticket-status" role="status">
          <span className={busy ? 'dot online' : 'dot'} />
          {status}
        </div>
        {rounds.length > 0 && (
          <div className="rounds">
            {rounds.map(({ round, total, avail }, index) => (
              <section className="round" key={`${round}/${index}`}>
                <header>
                  <h3>{round}</h3>
                  <span className="count">{total} ที่นั่งว่าง</span>
                </header>
                {avail.length > 0 ? (
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">โซน</th>
                        <th scope="col">ที่นั่งว่าง</th>
                      </tr>
                    </thead>
                    <tbody>
                      {avail.filter(isRecord).map((zone, index) => (
                        <tr key={index}>
                          <td>{displayValue(zone.zone)}</td>
                          <td className="numeric">{displayValue(zone.seats)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p>ไม่มีที่นั่งว่าง</p>
                )}
              </section>
            ))}
          </div>
        )}
        <Logs lines={logs} />
      </Panel>
    </>
  );
}
