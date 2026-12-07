import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock3,
  Cpu,
  Gauge,
  Layers3,
  MemoryStick,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Square,
  X,
} from 'lucide-react';
import type { Job, Status } from '../shared/jobs';
import { displayValue, Field, Heading, isRecord, Logs, Panel, readEvent } from './ui';

type Metrics = { rssMB: number; cpuPercent: number; lagMs: number };
type QueueAlert = { id: string; msg: string; jobId: string };
type Action = 'pause' | 'resume' | 'stop' | 'close';
const emptyLogs: string[] = [];
const jobStatuses: ReadonlySet<unknown> = new Set<Status>([
  'running',
  'paused',
  'stopped',
  'done',
  'error',
  'closed',
]);

function isJobStatus(value: unknown): value is Status {
  return jobStatuses.has(value);
}

function parseJob(value: unknown): Job | undefined {
  if (!isRecord(value)) return undefined;
  const { id, status, url, tabs, rows, logs, createdAt } = value;
  if (
    typeof id !== 'string' ||
    !isJobStatus(status) ||
    typeof url !== 'string' ||
    typeof tabs !== 'number' ||
    !isRecord(rows) ||
    !Array.isArray(logs) ||
    typeof createdAt !== 'number' ||
    !Number.isFinite(createdAt)
  )
    return undefined;
  const tabRows: Job['rows'] = {};
  for (const [key, row] of Object.entries(rows)) if (isRecord(row)) tabRows[key] = row;
  return {
    id,
    status,
    url,
    tabs,
    rows: tabRows,
    logs: logs.filter((line): line is string => typeof line === 'string'),
    createdAt,
  };
}

async function request(path: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch(path, options);
  if (response.status === 204) return undefined;
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const msg = isRecord(data) ? (data.message ?? data.error) : undefined;
    throw new Error(typeof msg === 'string' ? msg : 'เซิร์ฟเวอร์ไม่สามารถดำเนินการได้');
  }
  return data;
}

function beep(context: AudioContext | undefined) {
  if (context?.state !== 'running') return;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.frequency.value = 740;
  gain.gain.value = 0.05;
  oscillator.connect(gain).connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + 0.18);
}

export function useQueue() {
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const [metrics, setMetrics] = useState<Metrics>();
  const [defaultUrl, setDefaultUrl] = useState('');
  const [connected, setConnected] = useState(false);
  const [alerts, setAlerts] = useState<QueueAlert[]>([]);
  const audio = useRef<AudioContext | undefined>(undefined);
  const pendingJobs = useRef(new Map<string, Job>());
  const eventVersions = useRef(new Map<string, number>());

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const stream = new EventSource('/api/events');
    const updates = pendingJobs.current;
    let flushTimer: number | undefined;
    let metricTimer: number | undefined;
    let jobRequest = 0;
    const recentlyUpdated = new Set<string>();
    const refreshJobs = async () => {
      const sequence = ++jobRequest;
      recentlyUpdated.clear();
      const result = await request('/api/jobs', options).catch(() => undefined);
      if (!Array.isArray(result) || controller.signal.aborted || sequence !== jobRequest) return;
      const snapshots = result.map(parseJob).filter((job) => job !== undefined);
      setJobs((previous) => {
        const merged = { ...previous };
        for (const job of snapshots) {
          if (!recentlyUpdated.has(job.id)) merged[job.id] = job;
        }
        return merged;
      });
    };
    stream.onopen = () => {
      setConnected(true);
      void refreshJobs();
    };
    stream.onerror = () => setConnected(false);
    stream.addEventListener('job', (event) => {
      const job = parseJob(readEvent(event));
      if (!job) return;
      recentlyUpdated.add(job.id);
      eventVersions.current.set(job.id, (eventVersions.current.get(job.id) ?? 0) + 1);
      updates.set(job.id, job);
      if (flushTimer !== undefined) return;
      flushTimer = window.setTimeout(() => {
        const batch = Object.fromEntries(updates);
        updates.clear();
        flushTimer = undefined;
        setJobs((previous) => ({ ...previous, ...batch }));
      }, 100);
    });
    stream.addEventListener('alert', (event) => {
      const value = readEvent(event);
      if (!isRecord(value) || typeof value.msg !== 'string' || typeof value.jobId !== 'string') return;
      const { msg, jobId } = value;
      const id = typeof value.id === 'string' ? value.id : String(value.id ?? Date.now());
      setAlerts((previous) =>
        [{ id, msg, jobId }, ...previous.filter((alert) => alert.id !== id || alert.jobId !== jobId)].slice(
          0,
          4,
        ),
      );
      beep(audio.current);
    });
    const refreshMetrics = async () => {
      const value = await request('/api/metrics', options).catch(() => undefined);
      if (controller.signal.aborted) return;
      if (isRecord(value)) {
        const { rssMB, cpuPercent, lagMs } = value;
        if (typeof rssMB === 'number' && typeof cpuPercent === 'number' && typeof lagMs === 'number')
          setMetrics({ rssMB, cpuPercent, lagMs });
      }
      metricTimer = window.setTimeout(() => void refreshMetrics(), 4000);
    };
    void refreshJobs();
    void refreshMetrics();
    void request('/api/config', options)
      .then((value) => {
        if (!controller.signal.aborted && isRecord(value) && typeof value.queueUrl === 'string')
          setDefaultUrl(value.queueUrl);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      stream.close();
      window.clearTimeout(metricTimer);
      window.clearTimeout(flushTimer);
      updates.clear();
      eventVersions.current.clear();
      if (audio.current) {
        void audio.current.close().catch(() => {});
        audio.current = undefined;
      }
    };
  }, []);

  async function create(url: string, tabs: number) {
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    } catch {
      /* alerts remain visible */
    }
    const result = await request('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, tabs }),
    });
    const job = parseJob(result);
    if (!job) throw new Error('เซิร์ฟเวอร์ไม่ส่งข้อมูลงานกลับมา');
    setJobs((previous) => ({ ...previous, [job.id]: previous[job.id] ?? job }));
    return job.id;
  }

  async function control(id: string, action: Action) {
    const version = eventVersions.current.get(id);
    const result = await request(`/api/jobs/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
    const job = parseJob(result);
    if (job && version === eventVersions.current.get(id)) {
      pendingJobs.current.delete(id);
      setJobs((previous) => ({ ...previous, [id]: job }));
    }
  }

  return {
    jobs,
    connected,
    alerts,
    metrics,
    defaultUrl,
    create,
    control,
    dismiss: (selected: QueueAlert) =>
      setAlerts((previous) => previous.filter((alert) => alert !== selected)),
  };
}

const statusLabels: Record<string, string> = {
  running: 'กำลังทำงาน',
  paused: 'พักชั่วคราว',
  stopped: 'หยุดแล้ว',
  done: 'เสร็จแล้ว',
  error: 'ผิดพลาด',
  closed: 'ปิดแล้ว',
  queued: 'อยู่ในคิว',
  stillhere: 'อยู่ในคิว',
  prequeue: 'ห้องรอ',
  yesplease: 'ถึงคิว',
  ready: 'ถึงคิว',
  challenge: 'รอตรวจสอบ',
  gatekeeper: 'ที่ Gatekeeper',
  redirected: 'เปลี่ยนหน้าแล้ว',
  passed: 'ยืนยันผ่านคิว',
  blocked: 'ถูกบล็อก',
  waiting: 'กำลังรอ',
  opening: 'กำลังเปิด',
};
const buckets: Record<string, 'waiting' | 'ready' | 'passed' | 'blocked'> = {
  queued: 'waiting',
  stillhere: 'waiting',
  prequeue: 'waiting',
  yesplease: 'ready',
  ready: 'ready',
  gatekeeper: 'waiting',
  passed: 'passed',
  blocked: 'blocked',
};
const ranks: Record<string, number> = {
  passed: 0,
  yesplease: 1,
  ready: 1,
  challenge: 2,
  gatekeeper: 2,
  redirected: 3,
  stillhere: 4,
  queued: 5,
  prequeue: 6,
  waiting: 7,
  opening: 8,
  blocked: 9,
};
const actions = {
  pause: { label: 'พัก', icon: Pause },
  resume: { label: 'ทำต่อ', icon: Play },
  stop: { label: 'หยุด', icon: Square },
  close: { label: 'ปิดแท็บ', icon: X },
};
const number = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 1 });
const timestamp = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function Badge({ status }: { status: string }) {
  return (
    <span className={`badge ${status}`}>
      <span className="dot" />
      {statusLabels[status] ?? status}
    </span>
  );
}

const Tabs = memo(function Tabs({ rows }: { rows: Job['rows'] | undefined }) {
  const { entries, counts } = useMemo(() => {
    const counts = { waiting: 0, ready: 0, passed: 0, blocked: 0 };
    const entries = Object.entries(rows ?? {})
      .flatMap(([key, row]) => {
        if (!isRecord(row)) return [];
        const status = typeof row.status === 'string' ? row.status : 'opening';
        const bucket = buckets[status];
        if (bucket) counts[bucket]++;
        return [{ key, row, status }];
      })
      .sort((a, b) => (ranks[a.status] ?? 9) - (ranks[b.status] ?? 9));
    return { entries, counts };
  }, [rows]);
  const cards = [
    { label: 'แท็บทั้งหมด', value: entries.length, icon: Layers3, tone: 'total' },
    { label: 'อยู่ในคิว', value: counts.waiting, icon: Clock3, tone: 'waiting' },
    { label: 'ถึงคิวแล้ว', value: counts.ready, icon: Bell, tone: 'ready' },
    { label: 'ผ่านคิวแล้ว', value: counts.passed, icon: CheckCircle2, tone: 'passed' },
    { label: 'ถูกบล็อก', value: counts.blocked, icon: ShieldAlert, tone: 'blocked' },
  ];
  return (
    <>
      <div className="stat-grid">
        {cards.map(({ label, value, icon: Icon, tone }) => (
          <div className="stat" key={label}>
            <div className={`stat-icon ${tone}`}>
              <Icon size={18} aria-hidden="true" />
            </div>
            <strong>{number.format(value)}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <div className="table-scroll" tabIndex={0} aria-label="สถานะแท็บ">
        <table>
          <thead>
            <tr>
              {['แท็บ', 'สถานะ', 'เลขคิว', 'Queue ID', 'คิวข้างหน้า', 'อัปเดต', 'อีเวนต์'].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map(({ key, row, status }) => {
              const queueId =
                typeof row.queueId === 'string' && row.queueId !== '00000000-0000-0000-0000-000000000000'
                  ? row.queueId
                  : '';
              return (
                <tr key={key}>
                  <td className="numeric">#{displayValue(row.id ?? key)}</td>
                  <td>
                    <Badge status={status} />
                  </td>
                  <td className="numeric">{displayValue(row.queueNum)}</td>
                  <td className="numeric" title={queueId || undefined}>
                    {queueId ? `${queueId.split('-')[0]}…` : '—'}
                  </td>
                  <td className="numeric">{displayValue(row.ahead)}</td>
                  <td className="numeric">{displayValue(row.updated)}</td>
                  <td>{displayValue(row.eventName || row.title)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!entries.length && (
        <div className="empty">
          <Layers3 size={24} aria-hidden="true" />
          {rows ? 'กำลังรอข้อมูลแท็บ' : 'ยังไม่มีแท็บให้แสดง'}
        </div>
      )}
    </>
  );
});

function linkLabel(url: string) {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}${parsed.pathname}`;
  } catch {
    return url;
  }
}

const Resources = memo(function Resources({ metrics }: { metrics: Metrics | undefined }) {
  const stats = [
    { icon: MemoryStick, label: 'หน่วยความจำ', value: metrics?.rssMB, unit: 'MB' },
    { icon: Cpu, label: 'CPU', value: metrics?.cpuPercent, unit: '%' },
    { icon: Gauge, label: 'ความหน่วง', value: metrics?.lagMs, unit: 'ms' },
  ];
  return (
    <div className="resources" aria-label="ทรัพยากรเซิร์ฟเวอร์">
      {stats.map(({ icon: Icon, label, value, unit }) => (
        <span key={label}>
          <Icon size={15} aria-hidden="true" />
          {label} <strong>{value === undefined ? '—' : `${number.format(value)} ${unit}`}</strong>
        </span>
      ))}
    </div>
  );
});

export function Queue({ model }: { model: ReturnType<typeof useQueue> }) {
  const [selectedId, setSelectedId] = useState<string>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const jobs = useMemo(
    () => Object.values(model.jobs).sort((a, b) => b.createdAt - a.createdAt),
    [model.jobs],
  );
  const selected = (selectedId ? model.jobs[selectedId] : undefined) ?? jobs[0];
  const allowed: Action[] =
    selected?.status === 'running'
      ? ['pause', 'stop', 'close']
      : selected?.status === 'paused'
        ? ['resume', 'stop', 'close']
        : selected && selected.status !== 'closed'
          ? ['close']
          : [];

  return (
    <>
      <Heading title="จัดการคิว" description="เปิดงานคิวใหม่และติดตามสถานะของแต่ละแท็บแบบสด" />
      <Resources metrics={model.metrics} />
      {model.alerts.map((alert) => (
        <div className="notice" role="alert" key={`${alert.jobId}/${alert.id}`}>
          <Bell size={18} aria-hidden="true" />
          <span>{alert.msg}</span>
          <button className="button subtle" onClick={() => setSelectedId(alert.jobId)}>
            ดูงาน
          </button>
          <button className="icon-button" aria-label="ปิดการแจ้งเตือน" onClick={() => model.dismiss(alert)}>
            <X size={17} />
          </button>
        </div>
      ))}
      <Panel title="สร้างงานคิว">
        <form
          className="create-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (pending) return;
            const data = new FormData(event.currentTarget);
            setPending('create');
            setError('');
            try {
              setSelectedId(
                await model.create(
                  String(data.get('url')).trim() || model.defaultUrl,
                  Number(data.get('tabs')),
                ),
              );
            } catch (failure) {
              setError(failure instanceof Error ? failure.message : 'สร้างงานไม่สำเร็จ');
            } finally {
              setPending('');
            }
          }}
        >
          <Field label="ลิงก์หน้าคิว">
            <input
              name="url"
              type="url"
              placeholder={
                model.defaultUrl ? 'เว้นว่างเพื่อใช้ลิงก์ที่กำหนดไว้' : 'https://wait.thaiticketmajor.com/view?…'
              }
              required={!model.defaultUrl}
            />
          </Field>
          <Field label="จำนวนแท็บ">
            <input name="tabs" type="number" min={1} max={20} defaultValue={3} required />
          </Field>
          <button className="button primary" disabled={Boolean(pending)}>
            <Plus size={18} aria-hidden="true" />
            {pending === 'create' ? 'กำลังสร้าง' : 'เริ่มงานคิว'}
          </button>
        </form>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </Panel>
      <Panel title="งานคิว" aside={<span className="count">{jobs.length} งาน</span>}>
        {jobs.length > 0 && (
          <div className="job-picker">
            <Field label="เลือกงาน">
              <select value={selected?.id ?? ''} onChange={(event) => setSelectedId(event.target.value)}>
                {jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {timestamp.format(job.createdAt)} · {linkLabel(job.url)} ·{' '}
                    {statusLabels[job.status] ?? job.status}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        {selected && (
          <div className="job-toolbar">
            <div className="job-meta">
              <Badge status={selected.status} />
              <span className="muted">{selected.tabs} แท็บ</span>
            </div>
            <div className="button-group">
              {allowed.map((action) => {
                const { label, icon: Icon } = actions[action];
                return (
                  <button
                    className="button subtle"
                    key={action}
                    disabled={Boolean(pending)}
                    onClick={async () => {
                      if (action === 'close' && !window.confirm('ปิดแท็บทั้งหมดของงานนี้หรือไม่?')) return;
                      setPending(action);
                      setError('');
                      try {
                        await model.control(selected.id, action);
                      } catch (failure) {
                        setError(failure instanceof Error ? failure.message : 'ดำเนินการไม่สำเร็จ');
                      } finally {
                        setPending('');
                      }
                    }}
                  >
                    <Icon size={15} aria-hidden="true" />
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <Tabs rows={selected?.rows} />
        <Logs key={selected?.id} lines={selected?.logs ?? emptyLogs} />
      </Panel>
    </>
  );
}
