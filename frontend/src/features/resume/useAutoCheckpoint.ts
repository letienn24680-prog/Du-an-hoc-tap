import { useEffect, useRef } from 'react';
import { type SaveCheckpointInput, useCheckpointStore } from '../../store/useCheckpointStore';

/**
 * Shared autosave checkpoint hook:
 * - Debounces 1500ms after state changes.
 * - Immediately calls `flushCheckpointKeepalive` (`fetch(..., { keepalive: true })`)
 *   on `visibilitychange` (hidden) and `pagehide` so the last interaction is never dropped.
 */
export function useAutoCheckpoint(
  enabled: boolean,
  depsKey: string,
  payloadBuilder: () => SaveCheckpointInput | null
): void {
  const saveCheckpoint = useCheckpointStore((s) => s.saveCheckpoint);
  const flushCheckpointKeepalive = useCheckpointStore((s) => s.flushCheckpointKeepalive);
  const builderRef = useRef(payloadBuilder);
  builderRef.current = payloadBuilder;

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      const payload = builderRef.current();
      if (payload) {
        void saveCheckpoint(payload);
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [enabled, depsKey, saveCheckpoint]);

  useEffect(() => {
    if (!enabled) return;
    const handleFlush = () => {
      const payload = builderRef.current();
      if (payload) {
        void flushCheckpointKeepalive(payload);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleFlush();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', handleFlush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', handleFlush);
    };
  }, [enabled, flushCheckpointKeepalive]);
}
