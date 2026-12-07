export type Status = 'running' | 'paused' | 'stopped' | 'done' | 'error' | 'closed';
export interface Job {
  id: string;
  status: Status;
  url: string;
  tabs: number;
  rows: Record<string, Record<string, unknown>>;
  logs: string[];
  createdAt: number;
}
