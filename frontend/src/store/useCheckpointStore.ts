import { create } from 'zustand';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiKeepalivePost,
  apiPut,
} from '../lib/api';
import type {
  CheckpointItemType,
  CheckpointStatus,
  LearningCheckpoint,
} from '../types';

export type CloudSyncStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'offline_retry';

export interface SaveCheckpointInput {
  item_type: CheckpointItemType;
  item_id: string;
  textbook_id?: string | null;
  title: string;
  subtitle: string;
  progress_percent: number;
  status?: CheckpointStatus;
  checkpoint_data: Record<string, unknown>;
  force_overwrite?: boolean;
}

export interface ActiveResumeBanner {
  itemType: CheckpointItemType;
  itemId: string;
  label: string;
}

interface PendingCheckpointRetry {
  payload: SaveCheckpointInput;
  clientVersion: number;
}

interface CheckpointState {
  checkpoints: LearningCheckpoint[];
  syncStatus: CloudSyncStatus;
  lastSyncedAt: number | null;
  conflictCheckpoint: LearningCheckpoint | null;
  pendingRetryQueue: PendingCheckpointRetry[];
  activeResumeBanner: ActiveResumeBanner | null;
  loadingCheckpoints: boolean;

  fetchCheckpoints: () => Promise<LearningCheckpoint[]>;
  saveCheckpoint: (input: SaveCheckpointInput) => Promise<LearningCheckpoint | null>;
  flushCheckpointKeepalive: (input: SaveCheckpointInput) => Promise<void>;
  resetCheckpoint: (itemType: CheckpointItemType, itemId: string) => Promise<void>;
  acceptServerConflictCheckpoint: () => LearningCheckpoint | null;
  flushPendingRetries: () => Promise<void>;
  setActiveResumeBanner: (banner: ActiveResumeBanner | null) => void;
  getLatestByTypeAndId: (
    itemType: CheckpointItemType,
    itemId: string
  ) => LearningCheckpoint | null;
  resetStore: () => void;
}

export function clearCheckpointStore() {
  useCheckpointStore.getState().resetStore();
}

export const useCheckpointStore = create<CheckpointState>((set, get) => ({
  checkpoints: [],
  syncStatus: 'idle',
  lastSyncedAt: null,
  conflictCheckpoint: null,
  pendingRetryQueue: [],
  activeResumeBanner: null,
  loadingCheckpoints: false,

  fetchCheckpoints: async () => {
    set({ loadingCheckpoints: true });
    try {
      const list = await apiGet<LearningCheckpoint[]>('/api/checkpoints');
      set({
        checkpoints: Array.isArray(list) ? list : [],
        loadingCheckpoints: false,
      });
      return Array.isArray(list) ? list : [];
    } catch {
      set({ loadingCheckpoints: false });
      return get().checkpoints;
    }
  },

  saveCheckpoint: async (input) => {
    const existing = get().checkpoints.find(
      (c) => c.item_type === input.item_type && c.item_id === input.item_id
    );
    const clientVersion = existing?.version || 0;
    set({ syncStatus: 'saving' });

    try {
      const saved = await apiPut<LearningCheckpoint>('/api/checkpoints/upsert', {
        ...input,
        status: input.status || 'in_progress',
        client_version: clientVersion,
        force_overwrite: Boolean(input.force_overwrite),
      });

      set((s) => {
        const others = s.checkpoints.filter(
          (c) => !(c.item_type === saved.item_type && c.item_id === saved.item_id)
        );
        return {
          checkpoints: [saved, ...others],
          syncStatus: 'saved',
          lastSyncedAt: Date.now(),
          conflictCheckpoint: null,
          pendingRetryQueue: s.pendingRetryQueue.filter(
            (p) =>
              !(p.payload.item_type === input.item_type && p.payload.item_id === input.item_id)
          ),
        };
      });
      return saved;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const detailObj = (err.payload as { detail?: { server_checkpoint?: LearningCheckpoint } } | undefined)
          ?.detail;
        const serverCp = detailObj?.server_checkpoint || null;
        set({
          syncStatus: 'conflict',
          conflictCheckpoint: serverCp,
        });
        return null;
      }

      // Network drop / offline: keep latest payload in memory retry buffer without losing user work
      set((s) => {
        const filtered = s.pendingRetryQueue.filter(
          (p) =>
            !(p.payload.item_type === input.item_type && p.payload.item_id === input.item_id)
        );
        return {
          syncStatus: 'offline_retry',
          pendingRetryQueue: [...filtered, { payload: input, clientVersion }],
        };
      });
      return null;
    }
  },

  flushCheckpointKeepalive: async (input) => {
    const existing = get().checkpoints.find(
      (c) => c.item_type === input.item_type && c.item_id === input.item_id
    );
    try {
      await apiKeepalivePost('/api/checkpoints/flush', {
        ...input,
        status: input.status || 'in_progress',
        client_version: existing?.version || 0,
        force_overwrite: false,
      });
    } catch {
      // Queue for retry if page stays open
      set((s) => ({
        syncStatus: 'offline_retry',
        pendingRetryQueue: [
          ...s.pendingRetryQueue.filter(
            (p) =>
              !(p.payload.item_type === input.item_type && p.payload.item_id === input.item_id)
          ),
          { payload: input, clientVersion: existing?.version || 0 },
        ],
      }));
    }
  },

  resetCheckpoint: async (itemType, itemId) => {
    set((s) => ({
      checkpoints: s.checkpoints.filter(
        (c) => !(c.item_type === itemType && c.item_id === itemId)
      ),
      activeResumeBanner:
        s.activeResumeBanner?.itemType === itemType && s.activeResumeBanner?.itemId === itemId
          ? null
          : s.activeResumeBanner,
    }));
    try {
      await apiDelete(`/api/checkpoints/${itemType}/${encodeURIComponent(itemId)}`);
    } catch {
      // Non-fatal if offline or local-only item
    }
  },

  acceptServerConflictCheckpoint: () => {
    const serverCp = get().conflictCheckpoint;
    if (!serverCp) return null;
    set((s) => ({
      checkpoints: [
        serverCp,
        ...s.checkpoints.filter(
          (c) => !(c.item_type === serverCp.item_type && c.item_id === serverCp.item_id)
        ),
      ],
      conflictCheckpoint: null,
      syncStatus: 'saved',
      lastSyncedAt: Date.now(),
    }));
    return serverCp;
  },

  flushPendingRetries: async () => {
    const queue = get().pendingRetryQueue;
    if (queue.length === 0) return;
    for (const item of queue) {
      await get().saveCheckpoint(item.payload);
    }
  },

  setActiveResumeBanner: (activeResumeBanner) => set({ activeResumeBanner }),

  getLatestByTypeAndId: (itemType, itemId) =>
    get().checkpoints.find((c) => c.item_type === itemType && c.item_id === itemId) || null,

  resetStore: () =>
    set({
      checkpoints: [],
      syncStatus: 'idle',
      lastSyncedAt: null,
      conflictCheckpoint: null,
      pendingRetryQueue: [],
      activeResumeBanner: null,
      loadingCheckpoints: false,
    }),
}));
