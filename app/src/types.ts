import type { GatewayClient } from './api';
import type { Remote } from './remote';

export interface Camera {
  channel: number;
  name: string;
  floor: string;
  accent?: string;
  liveSub: string;
  liveMain: string;
  poster: string | null;
  source?: string;
  hasOverride?: boolean;
}

export interface TunnelStatus {
  mode: string;
  status: string;
  detail: string;
  relay: boolean;
  instaonId: string;
}

export interface StreamServerStatus {
  status: string;
  detail: string;
}

export interface DeviceInfo {
  deviceType: string | null;
  firmware: string | null;
  serial: string | null;
  authError: string | null;
  checkedAt: string | null;
}

export interface PlaybackInfo {
  supported: boolean;
  demo: boolean;
  backends: string[];
  seek: boolean;
  maxMinutes: number;
  retentionDays: number;
  idleTimeoutMs: number;
}

export interface Bootstrap {
  version: string;
  time: string;
  demo: boolean;
  configured: boolean;
  gateway: { id: string; name: string; hostname?: string };
  tunnel: TunnelStatus;
  streamServer: StreamServerStatus;
  device: DeviceInfo;
  warnings: string[];
  channels: number;
  cameras: Camera[];
  playback: PlaybackInfo;
}

export interface StatusPayload {
  version: string;
  time: string;
  demo: boolean;
  configured: boolean;
  tunnel: TunnelStatus;
  streamServer: StreamServerStatus;
  device: DeviceInfo;
  warnings: string[];
}

export interface Recording {
  channel: number;
  start: string;
  end: string;
  startMs: number;
  endMs: number;
  durationSeconds: number;
}

export interface RecordingListing {
  channel: number;
  date: string;
  source: string;
  recordings: Recording[];
  partial: boolean;
  error?: string;
}

export interface PlaybackSession {
  id: string;
  channel: number;
  start: string;
  end: string;
  durationSeconds: number;
  mode: string;
  backend: 'demo' | 'loadfile' | 'rtsp' | string;
  status: 'preparing' | 'ready' | 'error';
  complete: boolean;
  playlist: string | null;
  error: string | null;
  warning: string | null;
  segmentsReady: number;
}

export interface PairResponse {
  token: string;
  gateway: { id: string; name: string };
  demo: boolean;
  version: string;
}

export type GridLayout = '2x2' | '3x3' | '4x4';

export const GRID_LAYOUTS: Record<GridLayout, { cols: number; perPage: number; label: string; short: string }> = {
  '2x2': { cols: 2, perPage: 4, label: '2 × 2 grid', short: '4 cams' },
  '3x3': { cols: 3, perPage: 9, label: '3 × 3 grid', short: '9 cams' },
  '4x4': { cols: 4, perPage: 16, label: '4 × 4 grid', short: '16 cams' },
};

export interface AppSettings {
  layout: GridLayout;
  lastPlaybackChannel: number;
}

export type Route =
  | { name: 'boot' }
  | { name: 'setup' }
  | { name: 'live' }
  | { name: 'fullscreen'; channel: number }
  | { name: 'playback'; channel?: number }
  | { name: 'settings' };

export type ToastKind = 'info' | 'success' | 'error' | 'warn';

export interface AppContext {
  client: GatewayClient;
  remote: Remote;
  boot: Bootstrap | null;
  status: StatusPayload | null;
  online: boolean;
  settings: AppSettings;
  route: Route;
  gatewayUrl(): string;
  defaultGatewayUrl(): string;
  saveSettings(patch: Partial<AppSettings>): void;
  navigate(route: Route): void;
  toast(message: string, kind?: ToastKind, durationMs?: number): void;
  savePairing(url: string, token: string): void;
  unpair(message?: string): void;
  applyBootstrap(boot: Bootstrap): void;
  applyStatus(status: StatusPayload | null, online: boolean): void;
  refreshBootstrap(): Promise<Bootstrap | null>;
}

export interface Screen {
  destroy(): void;
  onBack?(): boolean | void;
  onStatus?(status: StatusPayload | null, online: boolean): void;
  onBootstrap?(boot: Bootstrap): void;
}
