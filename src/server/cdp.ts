import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

interface CdpStatus {
  ready: boolean;
  message: string;
}

const localHosts = ['127.0.0.1', 'localhost', '[::1]'];
const invalidEndpoint = 'กรุณาตั้ง CDP_URL เป็น http://127.0.0.1:9222 หรือ HTTP บนเครื่องนี้';
const notReady = 'ยังเชื่อมต่อเบราว์เซอร์ไม่ได้ กดเปิด Microsoft Edge เพื่อเริ่ม';
const ready = { ready: true, message: 'เชื่อมต่อเบราว์เซอร์แล้ว' };

let starting: { origin: string; result: Promise<CdpStatus> } | undefined;
let edge: ChildProcess | undefined;

function parseEndpoint(cdp: string) {
  try {
    const endpoint = new URL(cdp);
    if (
      endpoint.protocol === 'http:' &&
      localHosts.includes(endpoint.hostname) &&
      !endpoint.username &&
      !endpoint.password &&
      endpoint.pathname === '/' &&
      !endpoint.search &&
      !endpoint.hash
    ) {
      return endpoint;
    }
  } catch {
    return undefined;
  }
}

function isDebuggerAddress(value: unknown, endpoint: URL) {
  if (typeof value !== 'string') return false;
  try {
    const debuggerUrl = new URL(value);
    return (
      debuggerUrl.protocol === 'ws:' &&
      localHosts.includes(debuggerUrl.hostname) &&
      (debuggerUrl.port || '80') === (endpoint.port || '80') &&
      !debuggerUrl.username &&
      !debuggerUrl.password &&
      debuggerUrl.pathname.startsWith('/devtools/browser/')
    );
  } catch {
    return false;
  }
}

export async function cdpStatus(cdp: string): Promise<CdpStatus> {
  const endpoint = parseEndpoint(cdp);
  if (!endpoint) return { ready: false, message: invalidEndpoint };
  try {
    const response = await fetch(new URL('/json/version', endpoint), {
      redirect: 'error',
      signal: AbortSignal.timeout(900),
    });
    if (response.ok) {
      const data: unknown = await response.json();
      if (
        data &&
        typeof data === 'object' &&
        'webSocketDebuggerUrl' in data &&
        isDebuggerAddress(data.webSocketDebuggerUrl, endpoint)
      )
        return ready;
    }
  } catch {
    // The endpoint is unavailable until a compatible browser starts.
  }
  return { ready: false, message: notReady };
}

async function launchEdge(endpoint: URL): Promise<CdpStatus> {
  if ((await cdpStatus(endpoint.href)).ready) return ready;
  if (edge) {
    return { ready: false, message: 'Microsoft Edge เปิดอยู่ แต่ยังเชื่อมต่อไม่ได้ กรุณาตรวจสอบหน้าต่าง Edge' };
  }
  if (process.platform !== 'win32') {
    return {
      ready: false,
      message: 'เปิด Edge จากหน้านี้ได้บน Windows กรุณาเปิดเบราว์เซอร์พร้อม remote debugging ด้วยตนเอง',
    };
  }
  const executable = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter((folder): folder is string => Boolean(folder))
    .map((folder) => join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find(existsSync);
  if (!executable)
    return {
      ready: false,
      message: 'ไม่พบ Microsoft Edge กรุณาติดตั้ง Edge หรือเปิดเบราว์เซอร์พร้อม remote debugging',
    };

  const port = endpoint.port || '80';
  if (port === '0') return { ready: false, message: 'กรุณาระบุพอร์ต CDP คงที่ เช่น 9222' };
  const bindAddress = endpoint.hostname === '[::1]' ? '::1' : '127.0.0.1';
  let spawnError: string | undefined;
  try {
    const child = spawn(
      executable,
      [
        `--remote-debugging-port=${port}`,
        `--remote-debugging-address=${bindAddress}`,
        `--user-data-dir=${join(process.cwd(), '.edge-profile')}`,
        '--no-first-run',
        'about:blank',
      ],
      { detached: true, stdio: 'ignore', windowsHide: false },
    );
    edge = child;
    const clearEdge = () => {
      if (edge === child) edge = undefined;
    };
    child.once('exit', clearEdge);
    child.once('error', (error) => {
      spawnError = error.message;
      clearEdge();
    });
    child.unref();
  } catch (error) {
    spawnError = error instanceof Error ? error.message : String(error);
  }

  const deadline = Date.now() + 8000;
  while (!spawnError && Date.now() < deadline) {
    if ((await cdpStatus(endpoint.href)).ready) return ready;
    if (!spawnError) await wait(250);
  }
  return {
    ready: false,
    message: spawnError
      ? `เปิด Microsoft Edge ไม่สำเร็จ (${spawnError})`
      : `Edge ยังไม่ตอบที่พอร์ต ${port} กรุณาตรวจสอบว่าโปรไฟล์ .edge-profile เปิดอยู่และพอร์ตว่าง`,
  };
}

export async function startCdp(cdp: string): Promise<CdpStatus> {
  const endpoint = parseEndpoint(cdp);
  if (!endpoint) return { ready: false, message: invalidEndpoint };
  if (starting) {
    return starting.origin === endpoint.origin
      ? starting.result
      : { ready: false, message: 'กำลังเปิดเบราว์เซอร์ กรุณารอสักครู่' };
  }
  const result = launchEdge(endpoint);
  starting = { origin: endpoint.origin, result };
  try {
    return await result;
  } finally {
    starting = undefined;
  }
}
