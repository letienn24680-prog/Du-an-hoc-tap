import { describe, expect, it, vi } from 'vitest';
import { computeResumedDeadlineTimestamp } from '../features/resume/ResumeHub';
import { useAppStore } from '../store/useAppStore';
import { useCheckpointStore } from '../store/useCheckpointStore';
import { useExamStore } from '../store/useExamStore';

describe('Account-Only Cloud Sync & Checkpoint/Resume Engine', () => {
  it('handles flexible vs strict exam timers accurately on resume', () => {
    const now = 1_700_000_000_000;

    // Flexible mode resumes remaining_seconds from exact pause time
    const flex = computeResumedDeadlineTimestamp({
      timerMode: 'flexible',
      remainingSeconds: 600,
      nowMs: now,
    });
    expect(flex.expired).toBe(false);
    expect(flex.endTimeTimestamp).toBe(now + 600 * 1000);

    // Strict mode checks real deadline_at and auto-locks if expired
    const pastDeadline = new Date(now - 5000).toISOString();
    const strictExpired = computeResumedDeadlineTimestamp({
      timerMode: 'strict',
      deadlineAt: pastDeadline,
      nowMs: now,
    });
    expect(strictExpired.expired).toBe(true);

    const futureDeadline = new Date(now + 300_000).toISOString();
    const strictActive = computeResumedDeadlineTimestamp({
      timerMode: 'strict',
      deadlineAt: futureDeadline,
      nowMs: now,
    });
    expect(strictActive.expired).toBe(false);
    expect(strictActive.endTimeTimestamp).toBe(now + 300_000);
  });

  it('wipes checkpoint store cleanly on logoutAndPurge to isolate Account A from Account B', async () => {
    useAppStore.getState().setUser({ id: 'user_A', email: 'a@example.com', fullName: 'User A' });
    useCheckpointStore.setState({
      checkpoints: [
        {
          id: 'chk_1',
          user_id: 'user_A',
          item_type: 'quiz_attempt',
          item_id: 'exam_A',
          title: 'Đề của A',
          subtitle: 'Câu 3/10',
          progress_percent: 30,
          status: 'in_progress',
          checkpoint_data: {},
          version: 1,
          updated_at: new Date().toISOString(),
        },
      ],
      syncStatus: 'saved',
    });

    await useAppStore.getState().logoutAndPurge();

    expect(useAppStore.getState().user).toBeNull();
    expect(useCheckpointStore.getState().checkpoints).toHaveLength(0);
    expect(useExamStore.getState().currentExam).toBeNull();
  });

  it('retains unsaved checkpoint in offlineRetryQueue when save fails over network', async () => {
    useCheckpointStore.getState().resetStore();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network down'));

    const saved = await useCheckpointStore.getState().saveCheckpoint({
      item_type: 'study_guide',
      item_id: 'guide_1',
      title: 'Đề cương Toán 12',
      subtitle: 'Đã thuộc 4/10 câu',
      progress_percent: 40,
      checkpoint_data: { mastered_ids: ['q1', 'q2', 'q3', 'q4'] },
    });

    expect(saved).toBeNull();
    expect(useCheckpointStore.getState().syncStatus).toBe('offline_retry');
    expect(useCheckpointStore.getState().pendingRetryQueue).toHaveLength(1);
    expect(useCheckpointStore.getState().pendingRetryQueue[0].payload.item_id).toBe('guide_1');

    fetchSpy.mockRestore();
  });
});
