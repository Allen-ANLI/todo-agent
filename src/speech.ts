// 语音识别 API 仍带厂商前缀且未进标准 DOM 类型，这里只声明用到的最小结构。
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface SpeechWindow {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

export interface SpeechSession {
  stop(): void;
  cancel(): void;
}

interface SpeechCallbacks {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onError(message: string): void;
  onEnd(): void;
}

const errorMessages: Record<string, string> = {
  "not-allowed": "麦克风权限被拒绝，请在浏览器设置中允许访问。",
  "service-not-allowed": "语音识别服务不可用，请换个浏览器试试。",
  "audio-capture": "没有检测到麦克风。",
  network: "识别服务网络异常，请稍后重试。",
  "no-speech": "没有听到声音，请再说一次。",
};

export function speechSupported() {
  const speechWindow = window as SpeechWindow;
  return Boolean(speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition);
}

export function startSpeech(callbacks: SpeechCallbacks): SpeechSession | null {
  const speechWindow = window as SpeechWindow;
  const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
  if (!Recognition) return null;

  const recognition = new Recognition();
  recognition.lang = "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = true;

  let finalText = "";
  let disposed = false;
  recognition.onresult = (event) => {
    if (disposed) return;
    let interim = "";
    for (let index = event.resultIndex; index < event.results.length; index++) {
      const result = event.results[index];
      if (result.isFinal) finalText += result[0].transcript;
      else interim += result[0].transcript;
    }
    callbacks.onInterim(finalText + interim);
  };
  recognition.onerror = (event) => {
    if (disposed) return;
    const message = errorMessages[event.error];
    if (message) callbacks.onError(message);
  };
  recognition.onend = () => {
    if (disposed) return;
    callbacks.onFinal(finalText.trim());
    callbacks.onEnd();
  };

  recognition.start();
  return {
    stop: () => recognition.stop(),
    // 退出语音对话时用：丢弃未完成的识别，不再触发任何回调。
    cancel: () => {
      disposed = true;
      recognition.abort();
    },
  };
}

export function synthesisSupported() {
  return "speechSynthesis" in window;
}

// 按句分段朗读，规避部分浏览器长文本中途停住的问题；返回停止函数。
export function speak(text: string, onEnd: () => void): () => void {
  const synthesis = window.speechSynthesis;
  const chunks = text
    .split(/(?<=[。！？；!?;\n])/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (chunks.length === 0) {
    onEnd();
    return () => {};
  }

  let cancelled = false;
  let index = 0;
  function next() {
    if (cancelled) return;
    if (index >= chunks.length) {
      onEnd();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    index += 1;
    utterance.lang = "zh-CN";
    const voice = synthesis.getVoices().find((item) => item.lang.startsWith("zh"));
    if (voice) utterance.voice = voice;
    utterance.onend = next;
    utterance.onerror = next;
    synthesis.speak(utterance);
  }
  next();

  return () => {
    cancelled = true;
    synthesis.cancel();
  };
}
