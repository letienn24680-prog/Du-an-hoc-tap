import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Hand,
  Send,
  ImagePlus,
  ShieldAlert,
  Wifi,
  WifiOff,
  Trash2,
  BookOpen,
  Sparkles,
  Lock,
} from 'lucide-react';
import { MathText } from '../../components/MathText';
import {
  apiPost,
  BACKEND_UNCONFIGURED_MESSAGE,
  buildWsUrl,
  isBackendOnlineMisconfigured,
} from '../../lib/api';
import { useAppStore } from '../../store/useAppStore';
import { useCheckpointStore } from '../../store/useCheckpointStore';
import { useCleanerStore } from '../../store/useCleanerStore';
import { useSelfStudyStore } from '../../store/useSelfStudyStore';
import { useTextbookStore } from '../../store/useTextbookStore';
import { useTutorStore } from '../../store/useTutorStore';
import type { ActiveStudyContext, JumpSectionToolCall } from '../../types';
import { useAutoCheckpoint } from '../resume/useAutoCheckpoint';
import { fileToDataUrl, validateUploadedFile } from '../textbook/pdfUtils';
import { flattenIndexToCompactToc } from '../textbook/smartTextbookEngine';
import { PcmAudioPlayer } from './pcmPlayer';
import { WhiteboardPanel } from './WhiteboardPanel';
import {
  isEnglishSubject,
  pickAllowedTtsVoice,
  sanitizeTextForSpeech,
} from './speechSanitizer';
import {
  buildSystemCatalogSummary,
  retrieveSystemKnowledgeForQuery,
} from './systemKnowledgeBase';

type TutorVisualState = 'idle' | 'listening' | 'thinking' | 'speaking';

function mergeDisplayAndWhiteboard(displayText?: string, whiteboardContent?: string): string {
  const display = (displayText || '').trim();
  const wb = (whiteboardContent || '').trim();
  if (!wb || display.includes(wb)) {
    return display;
  }
  return display ? `${display}\n\n${wb}` : wb;
}

interface LiveTokenApiResponse {
  transport_hint: 'ephemeral' | 'proxy' | 'standard_voice';
  ephemeral_token?: string | null;
  ws_session_token: string;
  ws_path: string;
  model: string;
  expires_at: number;
  gemini_configured: boolean;
}

interface TutorChatApiResponse {
  speech_text: string;
  display_text: string;
  whiteboard_content: string;
  follow_up_question?: string | null;
  jump_tool_call?: JumpSectionToolCall | null;
}

interface ResolveCommandSimpleResponse {
  target_section_id?: string | null;
  pdf_page_start?: number | null;
  pdf_page_end?: number | null;
  printed_page_requested?: number | null;
}

type ConnectionBadge = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export const FaceToFaceTutor: React.FC = () => {
  const { selectedSubjectSeries, navigateTo } = useAppStore();
  const {
    cart,
    activeSubject,
    textbookIndex,
    activeStudyContext,
    jumpToSectionOrPage,
  } = useTextbookStore();
  const effectiveSubject =
    activeStudyContext?.subject || cart[0]?.subject || selectedSubjectSeries || activeSubject;
  const [activeChatSubject, setActiveChatSubject] = useState<string>('');
  const allowEnglishVoice = isEnglishSubject(activeChatSubject || effectiveSubject);
  const {
    messages,
    whiteboard,
    mode,
    autoLockMicDuringSpeech,
    questionContext,
    addMessage,
    addWhiteboardEntry,
    setMode,
    setAutoLockMicDuringSpeech,
    setQuestionContext,
    compressHistoryForTopicSwitch,
    clearSession,
  } = useTutorStore();
  const selectedStudySections = useSelfStudyStore((s) => s.selectedStudySections);

  const [visualState, setVisualState] = useState<TutorVisualState>('idle');
  const [connStatus, setConnStatus] = useState<ConnectionBadge>('disconnected');
  const [isVoiceActive, setIsVoiceActive] = useState(false);
  const [micWarning, setMicWarning] = useState<string | null>(null);
  const [textInput, setTextInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [isSendingText, setIsSendingText] = useState(false);

  const textInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Audio & WS refs for deterministic cleanup
  const audioCtxRef = useRef<AudioContext | null>(null);
  const pcmPlayerRef = useRef<PcmAudioPlayer | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const shouldKeepAliveRef = useRef<boolean>(false);
  const isStandardFallbackRef = useRef<boolean>(false);
  const autoLockRef = useRef<boolean>(autoLockMicDuringSpeech);
  const isSpeakingRef = useRef<boolean>(false);
  const lastKickedRevisionRef = useRef<number>(0);
  const prevTopicLabelRef = useRef<string>('');

  useEffect(() => {
    autoLockRef.current = autoLockMicDuringSpeech;
  }, [autoLockMicDuringSpeech]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const stopAllAudioPlayback = () => {
    pcmPlayerRef.current?.stopAll();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    isSpeakingRef.current = false;
  };

  const cleanupVoiceResources = () => {
    shouldKeepAliveRef.current = false;
    isStandardFallbackRef.current = false;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }

    stopAllAudioPlayback();

    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }

    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      workletNodeRef.current = null;
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      });
      mediaStreamRef.current = null;
    }

    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch {
        // Ignore
      }
      wsRef.current = null;
    }

    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        // Ignore
      }
      audioCtxRef.current = null;
    }
    pcmPlayerRef.current = null;

    setIsVoiceActive(false);
    setConnStatus('disconnected');
    setVisualState('idle');
  };

  // Cleanup on unmount / tab switch / account switch so browser mic light always turns off
  useEffect(() => {
    const forceStop = () => {
      cleanupVoiceResources();
    };
    window.addEventListener('studysgk:force-stop-media', forceStop);
    return () => {
      window.removeEventListener('studysgk:force-stop-media', forceStop);
      cleanupVoiceResources();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const voiceSessionIdRef = useRef<string>(
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : '00000000-0000-4000-8000-000000000101'
  );
  const { activeResumeBanner, setActiveResumeBanner } = useCheckpointStore();

  useAutoCheckpoint(
    messages.length > 0,
    `${messages.length}_${activeChatSubject}_${activeStudyContext?.sectionId || ''}`,
    () => {
      if (messages.length === 0) return null;
      const lastSummary =
        activeStudyContext?.sectionTitle ||
        cart[0]?.lesson ||
        activeChatSubject ||
        'Phiên vấn đáp AI';
      return {
        item_type: 'voice_session',
        item_id: voiceSessionIdRef.current,
        title: `Vấn đáp: ${activeChatSubject || 'Đa môn SGK'}`,
        subtitle: `Đang dừng ở ${lastSummary} (${messages.length} lượt thoại)`,
        progress_percent: Math.min(95, Math.max(10, messages.length * 10)),
        status: 'in_progress',
        checkpoint_data: {
          session_id: voiceSessionIdRef.current,
          lesson_id: activeStudyContext?.sectionId || null,
          last_summary: lastSummary,
          recent_messages: messages.slice(-6).map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text,
            createdAt: m.createdAt,
          })),
        },
      };
    }
  );

  const speakVietnameseFallback = (speechText: string, allowEnglishOverride?: boolean) => {
    const allowEn = allowEnglishOverride ?? allowEnglishVoice;
    const clean = sanitizeTextForSpeech(speechText, allowEn);
    if (!clean || !('speechSynthesis' in window)) return;

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    const voices = window.speechSynthesis.getVoices();
    const chosen = pickAllowedTtsVoice(voices, clean, allowEn);
    utter.lang = chosen.lang;
    if (chosen.voice) utter.voice = chosen.voice;

    utter.onstart = () => {
      isSpeakingRef.current = true;
      setVisualState('speaking');
    };
    utter.onend = () => {
      isSpeakingRef.current = false;
      setVisualState(shouldKeepAliveRef.current ? 'listening' : 'idle');
    };
    utter.onerror = () => {
      isSpeakingRef.current = false;
      setVisualState(shouldKeepAliveRef.current ? 'listening' : 'idle');
    };
    window.speechSynthesis.speak(utter);
  };

  const buildSectionMetaPayload = (ctx: ActiveStudyContext | null) =>
    ctx
      ? {
          section_id: ctx.sectionId,
          chapter_title: ctx.chapterTitle,
          lesson_title: ctx.lessonTitle,
          section_title: ctx.sectionTitle,
          printed_page_start: ctx.printedPageStart,
          printed_page_end: ctx.printedPageEnd,
          pdf_page_start: ctx.pdfPageStart,
          pdf_page_end: ctx.pdfPageEnd,
          page_offset: ctx.pageOffset,
        }
      : undefined;

  const buildSnippetsForCtx = (ctx: ActiveStudyContext | null) => {
    if (ctx) {
      const items: Array<{
        id: string;
        source_type: string;
        subject: string;
        chapter: string;
        lesson: string;
        page_number?: number;
        text?: string;
        image_base64?: string;
        label: string;
      }> = [];
      if (ctx.extractedText.trim()) {
        items.push({
          id: `ctx_${ctx.revision}`,
          source_type: ctx.sourceKind === 'pdf' ? 'pdf_text' : 'toc',
          subject: ctx.subject,
          chapter: ctx.chapterTitle,
          lesson: ctx.lessonTitle || ctx.sectionTitle,
          page_number: ctx.pdfPageStart,
          text: ctx.extractedText,
          label: ctx.sectionTitle,
        });
      }
      ctx.pageImages.slice(0, 4).forEach((img, i) => {
        items.push({
          id: `ctx_img_${ctx.revision}_${i}`,
          source_type: 'pdf_crop',
          subject: ctx.subject,
          chapter: ctx.chapterTitle,
          lesson: ctx.lessonTitle || ctx.sectionTitle,
          page_number: ctx.pdfPageStart + i,
          text: `Trang PDF ${ctx.pdfPageStart + i}`,
          image_base64: img,
          label: `${ctx.sectionTitle} (Tr.${ctx.printedPageStart + i})`,
        });
      });
      if (items.length > 0) return items;
    }
    return cart.map((s) => ({
      id: s.id,
      source_type: s.sourceType,
      subject: s.subject,
      chapter: s.chapter,
      lesson: s.lesson,
      page_number: s.pageNumber,
      text: s.text,
      image_base64: s.imageBase64,
      label: s.label,
    }));
  };

  const runKickoffTurn = async (ctx: ActiveStudyContext, speakReply: boolean) => {
    setIsSendingText(true);
    setVisualState('thinking');

    const kickoffMessage =
      ctx.triggeredBy === 'self_study'
        ? ctx.tutorStyle === 'oral_quiz'
          ? `[HỆ THỐNG BẮT ĐẦU KIỂM TRA VẤN ĐÁP] Học sinh vừa chọn tự học phần "${ctx.sectionTitle}". Hãy tóm tắt cực ngắn các công thức/ý chốt lên whiteboard_content, mở lời chào và ĐẶT NGAY Câu hỏi vấn đáp số 1 để kiểm tra khả năng nắm bài của học sinh.`
          : `[HỆ THỐNG BẮT ĐẦU GIẢNG BÀI TỰ HỌC] Học sinh vừa chọn tự học phần "${ctx.sectionTitle}". Hãy mở lời giảng ngay đúng phần kiến thức này theo từng bước dễ hiểu, đưa tóm tắt công thức trọng tâm vào whiteboard_content và đặt 1 câu hỏi gợi mở đầu tiên.`
        : `[HỆ THỐNG MỞ BÀI MỚI] Học sinh vừa nhảy tới "${ctx.sectionTitle}" (Trang sách ${ctx.printedPageStart}). Hãy xác nhận vị trí, tóm tắt 2-3 ý cốt lõi kèm công thức (nếu có) và đặt 1 câu hỏi mở đầu nhẹ nhàng.`;

    try {
      const res = await apiPost<TutorChatApiResponse>('/api/tutor/chat', {
        message: kickoffMessage,
        history: useTutorStore
          .getState()
          .messages.slice(-4)
          .map((m) => ({ role: m.role, text: m.text })),
        context_snippets: buildSnippetsForCtx(ctx),
        mode,
        subject: ctx.subject || effectiveSubject,
        compact_toc: flattenIndexToCompactToc(textbookIndex),
        is_kickoff: true,
        active_section_meta: buildSectionMetaPayload(ctx),
      });

      if (res.whiteboard_content && res.whiteboard_content.trim()) {
        addWhiteboardEntry(ctx.sectionTitle || effectiveSubject, res.whiteboard_content);
      }

      const combinedText = (res.display_text || '').trim() || res.whiteboard_content || '';
      if (combinedText) {
        addMessage({
          role: 'assistant',
          text: combinedText,
          speechText: res.speech_text,
        });
      }

      if (speakReply) {
        speakVietnameseFallback(
          res.speech_text || res.display_text,
          isEnglishSubject(ctx.subject || effectiveSubject)
        );
      } else {
        setVisualState(shouldKeepAliveRef.current ? 'listening' : 'idle');
      }
    } catch (err) {
      addMessage({
        role: 'assistant',
        text:
          err instanceof Error
            ? `Đã nạp phần kiến thức "${ctx.sectionTitle}", nhưng chưa gọi được Gia sư AI: ${err.message}`
            : `Đã mở tới ${ctx.sectionTitle} (Tr.${ctx.printedPageStart}).`,
      });
      setVisualState(shouldKeepAliveRef.current ? 'listening' : 'idle');
    } finally {
      setIsSendingText(false);
    }
  };

  /**
   * Execute jump_to_textbook_section tool call without resetting AudioContext or WebSocket.
   */
  const executeTutorJumpTool = async (call: JumpSectionToolCall): Promise<ActiveStudyContext | null> => {
    const state = useTextbookStore.getState();
    const compactToc = flattenIndexToCompactToc(state.textbookIndex);

    if (prevTopicLabelRef.current) {
      compressHistoryForTopicSwitch(prevTopicLabelRef.current);
    }

    let resolvedSectionId = call.target_section_id || null;
    let pdfStart: number | null = null;
    let pdfEnd: number | null = null;
    let printedReq: number | null = call.printed_page ?? null;

    try {
      const resolved = await apiPost<ResolveCommandSimpleResponse>('/api/textbook/resolve-command', {
        command: call.query || (call.printed_page ? `Mở trang ${call.printed_page}` : ''),
        page_offset: state.textbookIndex?.page_offset ?? 0,
        num_pages: Math.max(1, state.activePdfNumPages || state.textbookIndex?.num_pages || 100),
        compact_toc: compactToc,
      });
      resolvedSectionId = resolved.target_section_id || resolvedSectionId;
      pdfStart = resolved.pdf_page_start ?? null;
      pdfEnd = resolved.pdf_page_end ?? null;
      printedReq = resolved.printed_page_requested ?? printedReq;
    } catch {
      // Fallback directly to sectionId or printed_page if command API is unavailable
    }

    const newCtx = await jumpToSectionOrPage({
      sectionId: resolvedSectionId,
      pdfPageStart: pdfStart,
      pdfPageEnd: pdfEnd,
      printedPageRequested: printedReq,
      triggeredBy: 'tutor_tool',
    });

    if (newCtx) {
      prevTopicLabelRef.current = newCtx.sectionTitle;
      lastKickedRevisionRef.current = newCtx.revision;
    }
    return newCtx;
  };

  // Auto-Kickoff whenever activeStudyContext changes from Command Bar or TOC
  useEffect(() => {
    if (!activeStudyContext) return;
    if (activeStudyContext.revision <= lastKickedRevisionRef.current) return;
    lastKickedRevisionRef.current = activeStudyContext.revision;

    if (
      prevTopicLabelRef.current &&
      prevTopicLabelRef.current !== activeStudyContext.sectionTitle
    ) {
      compressHistoryForTopicSwitch(prevTopicLabelRef.current);
    }
    prevTopicLabelRef.current = activeStudyContext.sectionTitle;

    if (activeStudyContext.triggeredBy === 'tutor_tool') {
      return;
    }

    // If Live Audio WebSocket is open, inject context seamlessly without closing WebSocket/AudioContext
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      const langPolicy = isEnglishSubject(activeStudyContext.subject || effectiveSubject)
        ? 'Chỉ dùng Tiếng Việt và Tiếng Anh (tuyệt đối không dùng ngôn ngữ thứ ba).'
        : 'CHỈ ĐỌC VÀ NÓI 100% BẰNG TIẾNG VIỆT (không nói tiếng Anh hay ngôn ngữ khác).';
      wsRef.current.send(
        JSON.stringify({
          type: 'context_update',
          text:
            `[HỆ THỐNG CHUYỂN BÀI MỚI] Học sinh vừa mở "${activeStudyContext.sectionTitle}" ` +
            `(Trang sách ${activeStudyContext.printedPageStart}–${activeStudyContext.printedPageEnd}). ` +
            `${langPolicy} Hãy xác nhận đã mở đúng trang sách, tóm tắt nhanh 2-3 ý cốt lõi và hỏi 1 câu mở đầu.\n\n` +
            `NỘI DUNG SGK MỚI:\n${activeStudyContext.extractedText.slice(0, 3500)}`,
        })
      );
      return;
    }

    void runKickoffTurn(activeStudyContext, isVoiceActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStudyContext?.revision]);

  const sendStandardChatTurn = async (text: string, image?: string | null, speakReply = true) => {
    const trimmed = text.trim();
    if (!trimmed && !image) return;

    addMessage({
      role: 'user',
      text: trimmed || '[Đã gửi ảnh bài tập]',
      imageBase64: image || undefined,
    });
    setIsSendingText(true);
    setVisualState('thinking');

    try {
      const tbState = useTextbookStore.getState();
      const cleanerState = useCleanerStore.getState();
      const currentCtx = tbState.activeStudyContext;
      const cleanLessons = cleanerState.orderedIds
        .map((id) => cleanerState.lessonsMap[id])
        .filter(Boolean);

      const retrieval = retrieveSystemKnowledgeForQuery({
        query: trimmed,
        cart: tbState.cart,
        activeStudyContext: currentCtx,
        cleanLessons,
        cleanSubject: cleanerState.subject,
        textbookIndex: tbState.textbookIndex,
        activePdfFileName: tbState.activePdfFileName,
        hasAttachedImage: Boolean(image),
      });

      const resolvedSubject =
        currentCtx && !retrieval.hasDirectMatch && !trimmed
          ? currentCtx.subject
          : retrieval.detectedSubject;
      setActiveChatSubject(resolvedSubject);

      const res = await apiPost<TutorChatApiResponse>('/api/tutor/chat', {
        message: trimmed || 'Hãy xem ảnh bài tập này và hướng dẫn mình làm nhé.',
        image_base64: image || undefined,
        history: useTutorStore
          .getState()
          .messages.slice(-8)
          .map((m) => ({ role: m.role, text: m.text })),
        context_snippets: retrieval.matchedSnippets,
        question_context: questionContext || undefined,
        mode,
        subject: resolvedSubject,
        compact_toc: flattenIndexToCompactToc(tbState.textbookIndex),
        is_kickoff: false,
        active_section_meta: buildSectionMetaPayload(currentCtx),
        system_catalog: retrieval.systemCatalog,
      });

      // Handle hands-free jump_to_textbook_section tool call in Standard Voice / Text mode
      if (res.jump_tool_call) {
        const jumpedCtx = await executeTutorJumpTool(res.jump_tool_call);
        if (jumpedCtx) {
          await runKickoffTurn(jumpedCtx, speakReply);
          return;
        }
      }

      if (res.whiteboard_content && res.whiteboard_content.trim()) {
        addWhiteboardEntry(
          currentCtx?.sectionTitle || resolvedSubject || 'Ghi chú Gia sư',
          res.whiteboard_content
        );
      }

      const combinedText = mergeDisplayAndWhiteboard(res.display_text, res.whiteboard_content);
      addMessage({
        role: 'assistant',
        text: combinedText,
        speechText: res.speech_text,
      });

      if (speakReply) {
        speakVietnameseFallback(
          res.speech_text || res.display_text,
          isEnglishSubject(resolvedSubject)
        );
      } else {
        setVisualState(shouldKeepAliveRef.current ? 'listening' : 'idle');
      }
    } catch (err) {
      addMessage({
        role: 'assistant',
        text:
          err instanceof Error
            ? `Xin lỗi, chưa kết nối được Gia sư AI: ${err.message}`
            : 'Xin lỗi, đã có lỗi xảy ra khi liên hệ Gia sư AI.',
      });
      setVisualState('idle');
    } finally {
      setIsSendingText(false);
    }
  };

  const handleBargeIn = () => {
    stopAllAudioPlayback();
    setVisualState(isVoiceActive ? 'listening' : 'idle');
  };

  const startStandardVoiceRecognition = () => {
    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) {
      setMicWarning(
        'Trình duyệt này chưa hỗ trợ nhận diện giọng nói Web Speech API. Bạn có thể chat văn bản và đính kèm ảnh ngay bên dưới.'
      );
      textInputRef.current?.focus();
      return;
    }

    const rec = new RecognitionCtor();
    rec.lang = 'vi-VN';
    rec.continuous = true;
    rec.interimResults = false;
    recognitionRef.current = rec;

    rec.onresult = (event) => {
      if (autoLockRef.current && isSpeakingRef.current) return;
      const last = event.results[event.results.length - 1];
      if (!last || !last.isFinal) return;
      const transcript = last[0]?.transcript?.trim();
      if (transcript) {
        void sendStandardChatTurn(transcript, null, true);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed') {
        setMicWarning(
          'Quyền micro bị từ chối. Hãy bấm biểu tượng ổ khóa trên thanh địa chỉ trình duyệt -> Cho phép Microphone, rồi thử lại hoặc dùng khung chat bên dưới.'
        );
        cleanupVoiceResources();
        textInputRef.current?.focus();
      }
    };

    rec.onend = () => {
      if (shouldKeepAliveRef.current && isStandardFallbackRef.current) {
        try {
          rec.start();
        } catch {
          // Ignore restart race
        }
      }
    };

    isStandardFallbackRef.current = true;
    rec.start();
    setIsVoiceActive(true);
    setConnStatus('connected');
    setVisualState('listening');
  };

  const connectLiveWebSocket = (wsUrl: string) => {
    setConnStatus(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      reconnectAttemptRef.current = 0;
      setConnStatus('connected');
      setVisualState('listening');
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          data?: string;
          text?: string;
          message?: string;
          calls?: Array<{
            id: string;
            name: string;
            args?: { query?: string; target_section_id?: string; printed_page?: number };
          }>;
        };
        if (msg.type === 'tool_call' && msg.calls && msg.calls.length > 0) {
          void (async () => {
            for (const fc of msg.calls!) {
              if (fc.name === 'jump_to_textbook_section') {
                const newCtx = await executeTutorJumpTool({
                  query: fc.args?.query || '',
                  target_section_id: fc.args?.target_section_id,
                  printed_page: fc.args?.printed_page,
                });
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'tool_response',
                      call_id: fc.id,
                      name: fc.name,
                      result: newCtx
                        ? {
                            ok: true,
                            section_title: newCtx.sectionTitle,
                            chapter_title: newCtx.chapterTitle,
                            printed_page_start: newCtx.printedPageStart,
                            pdf_page_start: newCtx.pdfPageStart,
                            content_excerpt: newCtx.extractedText.slice(0, 3200),
                          }
                        : { ok: false, error: 'Không tìm thấy mục tương ứng trong sách.' },
                    })
                  );
                }
              }
            }
          })();
        } else if (msg.type === 'audio' && msg.data) {
          isSpeakingRef.current = true;
          setVisualState('speaking');
          pcmPlayerRef.current?.enqueueBase64Pcm24k(msg.data);
        } else if (msg.type === 'text' && msg.text) {
          addMessage({ role: 'assistant', text: msg.text });
        } else if (msg.type === 'interrupted') {
          stopAllAudioPlayback();
          setVisualState('listening');
        } else if (msg.type === 'turn_complete') {
          if (!pcmPlayerRef.current?.isPlaying) {
            isSpeakingRef.current = false;
            setVisualState('listening');
          }
        } else if (msg.type === 'error') {
          setMicWarning(
            msg.message || 'Phiên Live Audio tạm gián đoạn — đã tự chuyển sang nhận diện giọng nói trực tiếp.'
          );
          if (wsRef.current) {
            wsRef.current.onclose = null;
            wsRef.current.close();
            wsRef.current = null;
          }
          if (workletNodeRef.current) {
            try {
              workletNodeRef.current.disconnect();
            } catch {
              // Ignore
            }
            workletNodeRef.current = null;
          }
          shouldKeepAliveRef.current = true;
          startStandardVoiceRecognition();
        }
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = () => {
      if (!shouldKeepAliveRef.current) {
        setConnStatus('disconnected');
        return;
      }
      if (reconnectAttemptRef.current < 3) {
        reconnectAttemptRef.current += 1;
        const delayMs = Math.pow(2, reconnectAttemptRef.current - 1) * 1000; // 1s, 2s, 4s
        setConnStatus('reconnecting');
        reconnectTimerRef.current = window.setTimeout(() => {
          if (shouldKeepAliveRef.current) {
            connectLiveWebSocket(wsUrl);
          }
        }, delayMs);
      } else {
        setConnStatus('disconnected');
        setMicWarning(
          'Mất kết nối mạng quá 3 lần thử lại. Lịch sử hội thoại vẫn được giữ nguyên — bạn có thể bấm Bắt đầu lại hoặc chat văn bản.'
        );
        cleanupVoiceResources();
      }
    };
  };

  /**
   * Synchronous AudioContext initialization inside button onClick to satisfy Safari/Chrome autoplay policies.
   */
  const handleStartConversation = async () => {
    setMicWarning(null);

    // 1. Initialize & resume AudioContext synchronously in user gesture handler
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext | null = null;
    if (AudioCtx) {
      ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      audioCtxRef.current = ctx;
      pcmPlayerRef.current = new PcmAudioPlayer(ctx, (playing) => {
        isSpeakingRef.current = playing;
        if (playing) {
          setVisualState('speaking');
        } else if (shouldKeepAliveRef.current) {
          setVisualState('listening');
        }
      });
    }

    // 2. Check HTTPS / secure context & mediaDevices availability
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setMicWarning(
        'Trình duyệt chặn Micro vì trang chưa chạy qua HTTPS (hoặc localhost). Hãy chuyển sang HTTPS hoặc dùng khung chat văn bản bên dưới.'
      );
      textInputRef.current?.focus();
      return;
    }

    // 3. Request mic with hardware echoCancellation + noiseSuppression + autoGainControl
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
    } catch (err) {
      const name = (err as { name?: string })?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicWarning(
          'Bạn đã từ chối quyền Micro. Cách bật lại: Nhấn biểu tượng ổ khóa cạnh URL -> Quyền Microphone -> Cho phép, sau đó tải lại trang. Bạn vẫn có thể gõ chat ngay bên dưới.'
        );
      } else if (name === 'NotFoundError') {
        setMicWarning(
          'Không tìm thấy thiết bị Micro trên máy của bạn. Đã mở sẵn khung chat văn bản để bạn hỏi Gia sư.'
        );
      } else {
        setMicWarning('Không thể mở Micro trên thiết bị này. Bạn có thể chat văn bản bình thường.');
      }
      textInputRef.current?.focus();
      return;
    }

    shouldKeepAliveRef.current = true;
    isStandardFallbackRef.current = false;
    const supportsWorklet = Boolean(ctx && 'audioWorklet' in ctx);

    if (!supportsWorklet) {
      startStandardVoiceRecognition();
      return;
    }

    // 4. Primary Mode: Always start directly in Live Audio (PCM) via backend token
    if (isBackendOnlineMisconfigured()) {
      setMicWarning(BACKEND_UNCONFIGURED_MESSAGE);
      cleanupVoiceResources();
      return;
    }

    try {
      const tbState = useTextbookStore.getState();
      const cleanerState = useCleanerStore.getState();
      const cleanLessons = cleanerState.orderedIds
        .map((id) => cleanerState.lessonsMap[id])
        .filter(Boolean);
      const systemCatalog = buildSystemCatalogSummary({
        textbookIndex: tbState.textbookIndex,
        activePdfFileName: tbState.activePdfFileName,
        cleanLessons,
      });

      const tokenRes = await apiPost<LiveTokenApiResponse>('/api/live/token', {
        mode,
        subject: activeChatSubject || (activeStudyContext?.subject || 'Đa môn SGK'),
        session_id: voiceSessionIdRef.current,
        context_snippets: buildSnippetsForCtx(activeStudyContext),
        question_context: questionContext || undefined,
        compact_toc: flattenIndexToCompactToc(textbookIndex),
        system_catalog: systemCatalog,
      });

      if (tokenRes.transport_hint === 'standard_voice' || !tokenRes.gemini_configured) {
        startStandardVoiceRecognition();
        return;
      }

      if (ctx && mediaStreamRef.current) {
        await ctx.audioWorklet.addModule('/pcm-processor.js');
        const source = ctx.createMediaStreamSource(mediaStreamRef.current);
        const workletNode = new AudioWorkletNode(ctx, 'pcm-16k-processor');
        workletNodeRef.current = workletNode;

        const wsUrl = buildWsUrl(tokenRes.ws_path, { token: tokenRes.ws_session_token });
        connectLiveWebSocket(wsUrl);

        workletNode.port.onmessage = (ev) => {
          const { pcmBuffer, rms } = ev.data as { pcmBuffer?: ArrayBuffer; rms?: number };

          // Anti-echo lock: drop outgoing mic audio while AI speaker is active
          if (autoLockRef.current && isSpeakingRef.current) {
            return;
          }

          // Voice-activated barge-in if speaker lock is OFF and user speaks loudly
          if (!autoLockRef.current && isSpeakingRef.current && typeof rms === 'number' && rms > 0.08) {
            handleBargeIn();
          }

          if (pcmBuffer && wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(pcmBuffer);
          }
        };

        source.connect(workletNode);
        setIsVoiceActive(true);
      }
    } catch {
      // Automatic graceful downgrade to Standard Voice Mode for this session only
      startStandardVoiceRecognition();
    }
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const check = await validateUploadedFile(file);
    if (!check.valid || check.kind !== 'image') {
      setMicWarning(check.error || 'Vui lòng chọn file ảnh PNG/JPEG/WebP hợp lệ.');
      return;
    }
    const url = await fileToDataUrl(file);
    setAttachedImage(url);
  };

  const handleSendText = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!textInput.trim() && !attachedImage) || isSendingText) return;
    const msg = textInput;
    const img = attachedImage;
    setTextInput('');
    setAttachedImage(null);
    await sendStandardChatTurn(msg, img, isVoiceActive);
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-slate-50">
      {/* Top Pedagogical & Transport Controls */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* Socratic vs Direct */}
          <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setMode('socratic')}
              className={`rounded-md px-2 py-1 transition sm:px-2.5 ${
                mode === 'socratic' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600'
              }`}
            >
              Gợi mở
            </button>
            <button
              type="button"
              onClick={() => setMode('direct')}
              className={`rounded-md px-2 py-1 transition sm:px-2.5 ${
                mode === 'direct' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600'
              }`}
            >
              Giải nhanh
            </button>
          </div>

          <button
            type="button"
            onClick={() => setAutoLockMicDuringSpeech(!autoLockMicDuringSpeech)}
            title={
              autoLockMicDuringSpeech
                ? 'Khóa mic khi loa phát: Đang bật (chống vọng)'
                : 'Khóa mic khi loa phát: Đang tắt'
            }
            aria-label={
              autoLockMicDuringSpeech
                ? 'Khóa mic khi loa phát: Đang bật'
                : 'Khóa mic khi loa phát: Đang tắt'
            }
            aria-pressed={autoLockMicDuringSpeech}
            className={`flex items-center justify-center rounded-lg border p-1.5 transition ${
              autoLockMicDuringSpeech
                ? 'border-indigo-200 bg-indigo-50 text-indigo-600'
                : 'border-slate-200 bg-slate-50 text-slate-400 hover:text-slate-600'
            }`}
          >
            <Lock className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <span
            title={
              allowEnglishVoice
                ? 'Đang học môn Tiếng Anh: cho phép đọc Tiếng Việt và Tiếng Anh'
                : 'Môn thường: chỉ đọc 100% bằng Tiếng Việt'
            }
            className={`hidden rounded-full px-2 py-0.5 text-[11px] font-semibold md:inline-block ${
              allowEnglishVoice
                ? 'bg-sky-50 text-sky-700'
                : 'bg-indigo-50 text-indigo-700'
            }`}
          >
            {allowEnglishVoice ? 'Giọng: Việt + Anh' : 'Giọng: Chỉ Tiếng Việt'}
          </span>

          {/* Connection status badge */}
          <span
            className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold sm:px-2.5 ${
              connStatus === 'connected'
                ? 'bg-emerald-50 text-emerald-700'
                : connStatus === 'reconnecting' || connStatus === 'connecting'
                  ? 'bg-amber-50 text-amber-700'
                  : 'bg-slate-100 text-slate-500'
            }`}
          >
            {connStatus === 'connected' ? (
              <Wifi className="h-3 w-3" />
            ) : (
              <WifiOff className="h-3 w-3" />
            )}
            <span className="hidden sm:inline">
              {connStatus === 'connected'
                ? 'Đã kết nối'
                : connStatus === 'reconnecting'
                  ? 'Đang kết nối lại...'
                  : connStatus === 'connecting'
                    ? 'Đang nối...'
                    : 'Live Audio'}
            </span>
          </span>

          <button
            type="button"
            onClick={clearSession}
            title="Xóa hội thoại"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Active Context & Cross-Link Bar */}
      {activeResumeBanner?.itemType === 'voice_session' && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900 sm:px-4">
          <span>
            Đã khôi phục mạch hội thoại tại: <strong>{activeResumeBanner.label}</strong>
          </span>
          <button
            type="button"
            onClick={() => {
              clearSession();
              setActiveResumeBanner(null);
            }}
            className="font-bold text-emerald-700 underline"
          >
            Bắt đầu lại từ đầu
          </button>
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/70 px-3 py-1.5 text-xs text-indigo-900 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-indigo-600" />
          <span className="truncate">
            {questionContext
              ? `Đang hỏi câu đề ôn: ${questionContext.prompt.slice(0, 70)}...`
              : activeStudyContext
                ? `Đang học: ${activeStudyContext.sectionTitle} (Tr.${activeStudyContext.printedPageStart})`
                : cart.length > 0
                  ? `Đang nạp ${cart.length} đoạn SGK từ Giỏ kiến thức làm ngữ cảnh nền`
                  : 'Hỏi tự do mọi môn có trong hệ thống SGK (hoặc mở Sách Giáo Khoa để tải thêm PDF).'}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {questionContext && (
            <button
              type="button"
              onClick={() => setQuestionContext(null)}
              className="rounded-lg px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              Bỏ câu hỏi
            </button>
          )}
          <button
            type="button"
            onClick={() => navigateTo('textbook')}
            className="rounded-lg border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {activeStudyContext ? 'Xem trang sách' : 'Mở SGK'}
          </button>
          <button
            type="button"
            onClick={() => navigateTo('exam')}
            className="rounded-lg border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
          >
            {selectedStudySections.length > 0
              ? `Làm đề phần này (${selectedStudySections.length})`
              : 'Tạo đề'}
          </button>
          <button
            type="button"
            onClick={() => navigateTo('studio')}
            className="hidden rounded-lg border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 sm:inline-block"
          >
            Mindmap
          </button>
        </div>
      </div>

      {/* Main Chat & Voice Area (clean on both Mobile 360px & Desktop) */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden p-2.5 sm:gap-3 sm:p-3 lg:p-4">
        {/* Mic / HTTPS warning */}
        {micWarning && (
          <div className="flex shrink-0 items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>{micWarning}</span>
          </div>
        )}

        {/* Smart Whiteboard Panel (Formulas & Key Summaries) */}
        {whiteboard.length > 0 && <WhiteboardPanel entries={whiteboard} />}

        {/* Parallel Transcript (takes all remaining vertical space) */}
        <div className="flex min-h-[140px] flex-1 flex-col rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Phụ đề hội thoại (Nói & Gõ chữ liền mạch)
          </p>

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
            {messages.length === 0 && (
              <div className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-500">
                <Sparkles className="h-4 w-4 shrink-0 text-indigo-500" />
                <span>
                  Bấm biểu tượng micro cạnh nút Gửi để thoại trực tiếp với Gia sư AI, hoặc gõ câu
                  hỏi / gửi ảnh bài tập ở khung chat bên dưới.
                </span>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-sm sm:max-w-[82%] ${
                    m.role === 'user'
                      ? 'bg-indigo-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  {m.imageBase64 && (
                    <img
                      src={m.imageBase64}
                      alt="Ảnh bài tập"
                      className="mb-2 max-h-40 rounded-lg object-contain"
                    />
                  )}
                  {m.role === 'user' ? (
                    <p className="whitespace-pre-wrap">{m.text}</p>
                  ) : (
                    <MathText content={m.text} />
                  )}
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
        </div>
      </div>

      {/* Bottom Chat Input Bar */}
      <form
        onSubmit={(e) => void handleSendText(e)}
        className="shrink-0 border-t border-slate-200 bg-white p-2.5"
      >
        {isVoiceActive && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700">
            <span
              className={`h-2 w-2 rounded-full ${
                visualState === 'speaking'
                  ? 'animate-pulse bg-emerald-500'
                  : visualState === 'thinking'
                    ? 'animate-pulse bg-amber-500'
                    : 'animate-ping bg-indigo-600'
              }`}
            />
            <span>
              {visualState === 'speaking'
                ? 'Gia sư đang nói...'
                : visualState === 'thinking'
                  ? 'Đang suy nghĩ...'
                  : 'Đang nghe...'}
            </span>
          </div>
        )}

        {attachedImage && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-slate-100 p-1.5 text-xs">
            <img src={attachedImage} alt="Đính kèm" className="h-10 w-10 rounded object-cover" />
            <span className="flex-1 text-slate-600">Đã đính kèm ảnh bài tập</span>
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              className="font-semibold text-rose-600"
            >
              Xóa
            </button>
          </div>
        )}

        <div className="flex items-center gap-2">
          <label
            title="Gửi ảnh chụp bài tập"
            className="flex cursor-pointer items-center justify-center rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100"
          >
            <ImagePlus className="h-4 w-4" />
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleImagePick(e)}
              className="hidden"
            />
          </label>

          <input
            ref={textInputRef}
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder="Gõ câu hỏi cho Gia sư AI hoặc bấm micro..."
            className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500"
          />

          {!isVoiceActive ? (
            <button
              type="button"
              onClick={() => void handleStartConversation()}
              title="Bắt đầu nói (Vấn đáp giọng nói)"
              aria-label="Bắt đầu nói"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600 transition hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-600"
            >
              <Mic className="h-4 w-4" />
            </button>
          ) : (
            <>
              {visualState === 'speaking' && (
                <button
                  type="button"
                  onClick={handleBargeIn}
                  title="Ngắt lời gia sư"
                  aria-label="Ngắt lời"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500 text-white transition hover:bg-amber-600"
                >
                  <Hand className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={cleanupVoiceResources}
                title="Tắt micro"
                aria-label="Tắt micro"
                className="flex h-9 w-9 shrink-0 animate-pulse items-center justify-center rounded-xl bg-rose-600 text-white transition hover:bg-rose-700"
              >
                <MicOff className="h-4 w-4" />
              </button>
            </>
          )}

          <button
            type="submit"
            disabled={isSendingText || (!textInput.trim() && !attachedImage)}
            className="flex items-center gap-1 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{isSendingText ? '...' : 'Gửi'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
