import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import CoachMarkdown from './CoachMarkdown.jsx';

const QUICK_PROMPTS = [
  'Bugünkü antrenmanım için önceki kayıtlara göre hedef ağırlıklarımı söyle.',
  'Menü / ekran görüntüsü atıyorum, benim yerime en uygun yemeği seçip söyle.',
  'Son 7 günümü, makrolarımı ve postür hedeflerimi tablo halinde analiz et.',
  'Şu an dışarıdayım, kalan makroma göre ne yemeliyim?',
];

// Module-level session cache so switching tabs is instant & never flashes the empty state
const coachCache = {
  loaded: false,
  messages: [],
  models: [],
  inflight: null,
};

export function preloadCoachSession(force = false) {
  if (coachCache.loaded && !force) {
    return Promise.resolve(coachCache);
  }
  if (coachCache.inflight && !force) {
    return coachCache.inflight;
  }
  coachCache.inflight = fetch('/api/coach/messages')
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (d && Array.isArray(d.messages)) {
        coachCache.loaded = true;
        coachCache.messages = d.messages;
        coachCache.models = d.models || [];
      }
      return coachCache;
    })
    .catch(() => coachCache)
    .finally(() => {
      coachCache.inflight = null;
    });
  return coachCache.inflight;
}

const MAX_PHOTOS = 4; // keep in sync with MAX_COACH_IMAGES on the server

async function compressImageToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const maxDim = 768;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.76));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function formatModelBadge(modelId) {
  if (typeof modelId === 'string' && modelId.includes('+')) {
    // routed: Flash answered, Neon did the planning
    return { label: 'Flash + Neon plan', pillClass: 'bg-uni/15 text-uni-ink border-uni/30' };
  }
  switch (modelId) {
    case 'gemini-4-neon':
      return { label: '4 Neon', pillClass: 'bg-uni/15 text-uni-ink border-uni/30' };
    case 'gemini-4-carbon':
      return { label: '4 Carbon', pillClass: 'bg-uni/15 text-uni-ink border-uni/30' };
    case 'gemini-4-hydrogen':
      return { label: '4 Hydrogen', pillClass: 'bg-accent/15 text-accent-ink border-accent/30' };
    default:
      return { label: '3.8 Flash', pillClass: 'bg-info/15 text-info-ink border-info/30' };
  }
}

export default function CoachView({
  activeDate,
  selectedModel = 'gemini-3.8-flash',
  clearChatSignal = 0,
  onMessagesCountChange,
  onDataMutated,
}) {
  const [loadingHistory, setLoadingHistory] = useState(!coachCache.loaded);
  const [messages, setMessages] = useState(() => coachCache.messages);

  const [input, setInput] = useState('');
  const [photos, setPhotos] = useState([]); // compressed data URLs, max MAX_PHOTOS
  const [sending, setSending] = useState(false);
  const [streamPhase, setStreamPhase] = useState('thinking');
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollRef = useRef(null); // the chat's own scroll area (not the window)
  const contentRef = useRef(null);
  const textareaRef = useRef(null);
  const photoInputRef = useRef(null);
  const didInitialJumpRef = useRef(false);
  // "Stick to bottom" like Gemini/ChatGPT: follow new tokens only while the user
  // is already at the bottom; scrolling up to read old messages releases it.
  const stickToBottomRef = useRef(true);
  const lastClearSeqRef = useRef(clearChatSignal);

  const updateMessages = (updater) => {
    setMessages((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      coachCache.messages = next;
      return next;
    });
  };

  // Fetch / sync history cleanly without ever flashing the empty welcome screen
  useEffect(() => {
    let active = true;
    preloadCoachSession(!coachCache.loaded).then((cache) => {
      if (!active) return;
      setMessages(cache.messages);
      setLoadingHistory(false);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (onMessagesCountChange) {
      onMessagesCountChange(messages.length);
    }
  }, [messages.length, onMessagesCountChange]);

  useEffect(() => {
    if (clearChatSignal !== lastClearSeqRef.current) {
      lastClearSeqRef.current = clearChatSignal;
      fetch('/api/coach/messages', { method: 'DELETE' }).then(() => {
        coachCache.messages = [];
        setMessages([]);
      });
    }
  }, [clearChatSignal]);

  const pinToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // Initial open: jump to the latest message BEFORE paint (no visible scroll).
  // Afterwards: while stuck to the bottom, every new token keeps the end in view
  // instantly; per-token smooth scrolls fight each other and lag behind the text.
  useLayoutEffect(() => {
    if (loadingHistory) return;
    if (!didInitialJumpRef.current) {
      didInitialJumpRef.current = true;
      stickToBottomRef.current = true;
      pinToBottom();
      return;
    }
    if (stickToBottomRef.current) pinToBottom();
  }, [loadingHistory, messages]);

  // Markdown/table re-layout, images and the keyboard resizing the chat area all
  // change heights without a messages update: keep the bottom pinned through them.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      if (stickToBottomRef.current) pinToBottom();
    });
    if (scrollRef.current) ro.observe(scrollRef.current);
    if (contentRef.current) ro.observe(contentRef.current);
    return () => ro.disconnect();
  }, [loadingHistory]);

  const handleChatScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = dist < 80;
    setShowScrollBottom(dist > 280 && messages.length > 2);
  };

  const scrollToLatestSmooth = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  const handlePhotoPick = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) {
      setError(`Bir mesajda en fazla ${MAX_PHOTOS} fotoğraf gönderebilirsin.`);
    }
    const picked = files.slice(0, Math.max(0, room));
    const compressed = await Promise.all(
      picked.map((f) => compressImageToDataUrl(f).catch(() => null))
    );
    setPhotos((prev) => [...prev, ...compressed.filter(Boolean)].slice(0, MAX_PHOTOS));
  };

  const removePhoto = (idx) => setPhotos((prev) => prev.filter((_, i) => i !== idx));

  const handleCopyMsg = async (m) => {
    await navigator.clipboard.writeText(m.content || '');
    setCopiedId(m.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const sendPrompt = async (customText) => {
    const text = (customText !== undefined ? customText : input).trim();
    if (!text && photos.length === 0) return;

    setError('');
    setSending(true);
    setStreamPhase('thinking');
    stickToBottomRef.current = true; // sending always brings you to the reply

    const nowTs = Date.now();
    const optimisticUser = {
      id: `temp-u-${nowTs}`,
      role: 'user',
      content: text || 'Bu görseli analiz et.',
      hasImage: photos.length > 0,
      imageCount: photos.length,
      model: selectedModel,
    };
    const streamMsgId = `temp-a-${nowTs}`;
    const streamingAssistant = {
      id: streamMsgId,
      role: 'assistant',
      content: '',
      actions: [],
      model: selectedModel,
      streaming: true,
    };
    const imgPayload = photos;

    updateMessages((prev) => [...prev, optimisticUser, streamingAssistant]);
    if (customText === undefined) {
      setInput('');
      if (textareaRef.current) textareaRef.current.style.height = '';
    }
    setPhotos([]);

    try {
      const res = await fetch('/api/coach/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          model: selectedModel,
          date: activeDate,
          imageDataUrls: imgPayload.length > 0 ? imgPayload : undefined,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'AI akışı başlatılamadı.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let currentEvent = 'message';

      const handleFrame = (eventType, rawData) => {
        if (!rawData) return;
        let payload;
        try {
          payload = JSON.parse(rawData);
        } catch {
          return;
        }

        if (eventType === 'status') {
          setStreamPhase(payload.phase || 'thinking');
        } else if (eventType === 'action') {
          updateMessages((prev) =>
            prev.map((m) =>
              m.id === streamMsgId
                ? { ...m, actions: [...(m.actions || []), payload.summary] }
                : m
            )
          );
          onDataMutated();
        } else if (eventType === 'delta') {
          setStreamPhase('writing');
          updateMessages((prev) =>
            prev.map((m) =>
              m.id === streamMsgId
                ? { ...m, content: (m.content || '') + (payload.text || '') }
                : m
            )
          );
        } else if (eventType === 'done' && payload.message) {
          updateMessages((prev) =>
            prev.map((m) => (m.id === streamMsgId ? payload.message : m))
          );
          if (payload.message.actions?.length > 0) {
            onDataMutated();
          }
        } else if (eventType === 'error') {
          throw new Error(payload.error || 'AI yanıt hatası');
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            handleFrame(currentEvent, line.slice(5).trim());
          }
        }
      }
    } catch (err) {
      setError(err.message);
      updateMessages((prev) =>
        prev.filter((m) => !(m.id === streamMsgId && !m.content && !m.actions?.length))
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollRef}
        onScroll={handleChatScroll}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain -mx-3.5 px-3.5"
      >
      <div ref={contentRef} className="space-y-4 pb-3">

        {/* Calm Gemini-Style Shimmer Skeleton while initial history loads (never flashes Empty State!) */}
        {loadingHistory ? (
          <div className="py-10 px-3 space-y-6 animate-panel-enter">
            <div className="flex justify-end">
              <div className="h-10 w-48 rounded-3xl rounded-br-md gemini-shimmer-bar" />
            </div>
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-full bg-accent/20 flex items-center justify-center">
                  <Sparkles className="w-3.5 h-3.5 text-accent-ink animate-pulse" />
                </div>
                <span className="text-xs font-semibold text-muted">
                  Sohbet hazırlanıyor...
                </span>
              </div>
              <div className="h-3.5 w-11/12 rounded-full gemini-shimmer-bar" />
              <div className="h-3.5 w-4/5 rounded-full gemini-shimmer-bar" />
              <div className="h-3.5 w-3/5 rounded-full gemini-shimmer-bar" />
            </div>
          </div>
        ) : messages.length === 0 ? (
          /* Gemini-style Clean Greeting & Starter Chips when chat is genuinely empty */
          <div className="py-8 px-2 space-y-5 animate-panel-enter">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-accent-ink">
                <Sparkles className="w-4 h-4" />
                <span>Merhaba kanka</span>
              </div>
              <h2 className="text-xl font-extrabold tracking-tight text-ink">
                Bugün beslenme veya antrenmanda neyi kaydedelim?
              </h2>
              <p className="text-xs text-muted leading-relaxed">
                Yediğin öğünü, içtiğin suyu veya menü fotoğrafını doğrudan gönder; veritabanına otomatik işlenir.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2">
              {QUICK_PROMPTS.map((q, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => sendPrompt(q)}
                  className="text-left text-[13px] text-ink-2 bg-surface/75 hover:bg-surface border border-line/90 rounded-2xl px-4 py-3 transition-colors active:scale-99"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          /* Gemini-style Calm Conversation Stream (soft user bubbles + clean assistant stream) */
          <div className="space-y-5 pt-1 animate-panel-enter">
            {messages.map((m) => {
              const isUser = m.role === 'user';

              if (isUser) {
                return (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[84%] rounded-3xl rounded-br-md bg-surface-2/95 border border-line-strong/70 text-ink px-4 py-2.5 text-[13.5px] leading-relaxed shadow-sm">
                      {m.hasImage && (
                        <div className="text-[11px] font-semibold text-accent-ink mb-1">
                          📷 {m.imageCount > 1 ? `${m.imageCount} fotoğraf eklendi` : 'Fotoğraf eklendi'}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{m.content}</div>
                    </div>
                  </div>
                );
              }

              const badge = formatModelBadge(m.model);

              return (
                <div key={m.id} className="space-y-2.5 px-0.5">
                  {/* Subtle Gemini Sparkle Header */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-full bg-accent/20 border border-accent/30 text-accent-ink flex items-center justify-center">
                        <Sparkles className={`w-3.5 h-3.5 ${m.streaming ? 'animate-pulse' : ''}`} />
                      </div>
                      <span className="text-xs font-bold text-ink-2">AI Koç</span>
                      {m.model && (
                        <span
                          className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${badge.pillClass}`}
                        >
                          {badge.label}
                        </span>
                      )}
                    </div>

                    {!m.streaming && m.content && (
                      <button
                        type="button"
                        onClick={() => handleCopyMsg(m)}
                        aria-label="Yanıtı kopyala"
                        className="p-1.5 rounded-lg text-faint hover:text-ink-2 hover:bg-surface-2/60 transition-colors"
                      >
                        {copiedId === m.id ? (
                          <Check className="w-3.5 h-3.5 text-accent-ink" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {/* Executed SQLite Tool Action Pills */}
                  {m.actions?.length > 0 && (
                    <div className="pl-8 space-y-1.5">
                      {m.actions.map((act, idx) => (
                        <div
                          key={idx}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent-ink bg-accent/10 border border-accent/25 rounded-xl px-3 py-1.5 mr-1.5"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-accent-ink" />
                          <span>{act}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Clean Streamed Markdown Body */}
                  <div className="pl-8">
                    {m.content ? (
                      <div className="relative">
                        <CoachMarkdown content={m.content} />
                        {m.streaming && (
                          <span className="inline-block w-2 h-4 ml-1 align-middle bg-accent rounded-sm animate-pulse" />
                        )}
                      </div>
                    ) : m.streaming ? (
                      <div className="space-y-2 py-1">
                        <div className="text-xs font-medium text-muted">
                          {streamPhase === 'planning'
                            ? 'Neon planı hazırlıyor (1–2 dk sürebilir)...'
                            : streamPhase === 'tools'
                            ? 'Veritabanına kaydediliyor...'
                            : 'Yanıt hazırlanıyor...'}
                        </div>
                        <div className="h-3 w-4/5 rounded-full gemini-shimmer-bar" />
                        <div className="h-3 w-3/5 rounded-full gemini-shimmer-bar" />
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {error && (
          <div className="rounded-2xl bg-danger/40 border border-danger/30 p-3 text-xs text-danger-ink">
            {error}
          </div>
        )}
      </div>
      </div>

      {/* Composer sits below the scroll area (never over the messages) */}
      <div className="relative shrink-0 pt-1 pb-2">
        {showScrollBottom && (
          <div className="absolute -top-11 left-0 right-0 flex justify-center pointer-events-none">
            <button
              type="button"
              onClick={scrollToLatestSmooth}
              aria-label="En son mesaja in"
              className="pointer-events-auto flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface/95 border border-line-strong/80 text-xs font-semibold text-ink-2 shadow-lg backdrop-blur-md active:scale-95"
            >
              <ArrowDown className="w-3.5 h-3.5 text-accent-ink" />
              <span>En alta in</span>
            </button>
          </div>
        )}

        <div className="rounded-3xl bg-surface/95 backdrop-blur-xl border border-line-strong/80 px-2.5 py-2 shadow-2xl shadow-black/40 space-y-2">
          {photos.length > 0 && (
            <div className="flex gap-2 overflow-x-auto px-1 pt-1.5 pb-0.5">
              {photos.map((src, idx) => (
                <div key={idx} className="relative shrink-0">
                  <img
                    src={src}
                    alt={`Fotoğraf ${idx + 1}`}
                    className="h-16 w-16 rounded-2xl border border-line-strong object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => removePhoto(idx)}
                    aria-label={`Fotoğraf ${idx + 1} kaldır`}
                    className="absolute -top-1.5 -right-1.5 p-1 rounded-full bg-bg border border-line-strong text-ink"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
              {photos.length < MAX_PHOTOS && (
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  aria-label="Bir fotoğraf daha ekle"
                  className="h-16 w-16 shrink-0 rounded-2xl border border-dashed border-line-strong text-muted flex flex-col items-center justify-center text-[10px] gap-0.5"
                >
                  <Camera className="w-4 h-4" />
                  {photos.length}/{MAX_PHOTOS}
                </button>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendPrompt();
            }}
            className="flex items-end gap-1.5"
          >
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={handlePhotoPick}
            />
            <button
              type="button"
              onClick={() => photoInputRef.current?.click()}
              aria-label="Yemek veya postür fotoğrafı ekle"
              className="w-10 h-10 rounded-full hover:bg-surface-2 text-ink-2 flex items-center justify-center shrink-0 transition-colors active:scale-95"
            >
              <Camera className="w-5 h-5" />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              enterKeyHint="send"
              onChange={(e) => {
                setInput(e.target.value);
                // grow with the text up to max-h, like Gemini
                const t = e.target;
                t.style.height = 'auto';
                t.style.height = `${Math.min(t.scrollHeight, 112)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendPrompt();
                }
              }}
              placeholder="AI Koç'a yaz veya fotoğraf ekle..."
              className="flex-1 max-h-28 bg-transparent px-1.5 py-2 text-base text-ink placeholder:text-faint focus:outline-none resize-none"
            />

            <button
              type="submit"
              disabled={sending || (!input.trim() && photos.length === 0)}
              aria-label="Gönder"
              className="w-10 h-10 rounded-full bg-accent hover:bg-accent disabled:bg-surface-2 disabled:text-faint text-on-accent flex items-center justify-center shrink-0 font-bold transition-colors active:scale-95"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
