import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChatMessage } from "../shared/chat.ts";
import { requestReply } from "./chat-client.ts";
import { ChatHistory } from "./ChatHistory.tsx";
import {
  speechSupported,
  speak,
  startSpeech,
  synthesisSupported,
  type SpeechSession,
} from "./speech.ts";
import { TaskPanel } from "./TaskPanel.tsx";

function isSendShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  // 中文输入法会用 Enter 确认选词，部分浏览器此时只报告键码 229。
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

export default function App() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const [voicePhase, setVoicePhase] = useState<"off" | "listening" | "waiting" | "speaking">("off");
  const input = useRef<HTMLTextAreaElement>(null);
  const voiceActive = useRef(false);
  const voiceHandles = useRef<{ recognition: SpeechSession | null; speech: (() => void) | null }>({
    recognition: null,
    speech: null,
  });
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  async function send(text: string) {
    const content = text.trim();
    if (!content || pending || voiceActive.current) return;
    const outgoing: ChatMessage[] = [...messages, { role: "user", content }];
    setMessages(outgoing);
    setDraft("");
    setPending(true);
    setError("");
    try {
      const answer = await requestReply(outgoing);
      setMessages([...outgoing, { role: "assistant", content: answer }]);
      setVersion((value) => value + 1);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
    } finally {
      setPending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  function listen() {
    if (!voiceActive.current) return;
    setVoicePhase("listening");
    setDraft("");
    setError("");
    voiceHandles.current.recognition = startSpeech({
      onInterim: (text) => {
        if (voiceActive.current) setDraft(text);
      },
      onFinal: (text) => {
        void answerVoice(text);
      },
      onError: setError,
      onEnd: () => {
        voiceHandles.current.recognition = null;
      },
    });
  }

  // 语音对话循环：听到完整一句 → 发送 → 朗读回复 → 继续听。
  async function answerVoice(text: string) {
    if (!voiceActive.current) return;
    const content = text.trim();
    if (!content) {
      listen();
      return;
    }
    const previous = messagesRef.current;
    const outgoing: ChatMessage[] = [...previous, { role: "user", content }];
    setMessages(outgoing);
    setDraft("");
    setPending(true);
    setVoicePhase("waiting");
    setError("");
    try {
      const answer = await requestReply(outgoing);
      setMessages([...outgoing, { role: "assistant", content: answer }]);
      setVersion((value) => value + 1);
      if (!voiceActive.current) return;
      if (!synthesisSupported()) {
        listen();
        return;
      }
      setVoicePhase("speaking");
      voiceHandles.current.speech = speak(answer, () => {
        voiceHandles.current.speech = null;
        listen();
      });
    } catch (cause) {
      setMessages(previous);
      setDraft(content);
      setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
      listen();
    } finally {
      setPending(false);
    }
  }

  function toggleVoice() {
    if (voiceActive.current) {
      voiceActive.current = false;
      voiceHandles.current.recognition?.cancel();
      voiceHandles.current.speech?.();
      voiceHandles.current = { recognition: null, speech: null };
      setVoicePhase("off");
      setPending(false);
      setDraft("");
      return;
    }
    voiceActive.current = true;
    listen();
  }

  useEffect(() => {
    return () => {
      voiceActive.current = false;
      voiceHandles.current.recognition?.cancel();
      voiceHandles.current.speech?.();
    };
  }, []);

  return (
    <div className="app">
      <header>
        <img src="/logo.png" alt="" />
        <strong>TokeNow</strong>
        <span>小明智能体</span>
        <button
          className="panel-toggle"
          aria-controls="task-panel"
          aria-expanded={panelOpen}
          onClick={() => setPanelOpen(!panelOpen)}
        >
          清单
        </button>
      </header>
      <main>
        <div className="chat">
          <ChatHistory messages={messages} pending={pending} onSelectPrompt={send} />
          <div className="compose">
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send(draft);
              }}
            >
              <textarea
                aria-label="消息"
                ref={input}
                placeholder={voicePhase === "listening" ? "正在听，说完自动发送…" : "输入消息…"}
                rows={2}
                value={draft}
                readOnly={pending || voicePhase !== "off"}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (isSendShortcut(event)) {
                    event.preventDefault();
                    void send(draft);
                  }
                }}
              />
              {speechSupported() && (
                <button
                  type="button"
                  className={voicePhase === "off" ? "mic" : `mic ${voicePhase}`}
                  onClick={toggleVoice}
                  aria-label={voicePhase === "off" ? "开始语音对话" : "结束语音对话"}
                  title={voicePhase === "off" ? "语音对话" : "结束语音对话"}
                >
                  {voicePhase === "off" ? (
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <rect x="9" y="2" width="6" height="12" rx="3" />
                      <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
                      <line x1="12" y1="19" x2="12" y2="22" />
                    </svg>
                  ) : (
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
                    </svg>
                  )}
                </button>
              )}
              <button
                className="send"
                disabled={pending || voicePhase !== "off" || !draft.trim()}
                aria-label="发送消息"
              >
                ↑
              </button>
            </form>
            <small>
              {voicePhase === "listening"
                ? "正在听…说完自动发送，点红色按钮结束"
                : voicePhase === "waiting"
                  ? "小明思考中…点按钮可结束语音对话"
                  : voicePhase === "speaking"
                    ? "小明朗读中…点绿色按钮结束"
                    : "Enter 发送 · Shift + Enter 换行"}
            </small>
          </div>
        </div>
        <TaskPanel version={version} open={panelOpen} />
      </main>
    </div>
  );
}
