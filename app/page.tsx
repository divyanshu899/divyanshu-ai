"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";

interface Attachment {
  mimeType: string;
  data: string;
  name: string;
  previewUrl?: string;
}

interface Message {
  role: "user" | "model";
  content: string;
  attachments?: Attachment[];
  generatedImage?: string;
  isError?: boolean;
}

interface ChatSession {
  id: string;
  title: string;
  messages: Message[];
  updatedAt: number;
}

type Persona = "general" | "tutor" | "coder" | "writer";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB
const STORAGE_KEY = "divyanshu_ai_sessions_v1";

const PERSONAS: { id: Persona; label: string }[] = [
  { id: "general", label: "General" },
  { id: "tutor", label: "Study Tutor" },
  { id: "coder", label: "Coder" },
  { id: "writer", label: "Writer" },
];

const QUICK_PROMPTS = [
  {
    label: "Explain a concept",
    prompt: "Explain photosynthesis simply with key steps.",
  },
  {
    label: "Today's news",
    prompt: "What are the top news headlines in India today?",
  },
  {
    label: "Study helper",
    prompt:
      "Create a quick revision checklist and 5 MCQs on human heart anatomy.",
  },
  {
    label: "Create an image",
    prompt: "A futuristic glowing bioluminescent forest at night",
    isImage: true,
  },
];

const SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
};

function toSubscripts(digits: string): string {
  return digits
    .split("")
    .map((ch) => SUBSCRIPT_MAP[ch] ?? ch)
    .join("");
}

function formatReadableMarkdown(raw: string): string {
  let text = raw;

  // Convert $$...$$ LaTeX blocks (especially chemistry equations like H2O, CO2, C6H12O6)
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, expr: string) => {
    let clean = expr
      .replace(/\\text\{([^}]*)\}/g, "$1")
      .replace(/\\mathrm\{([^}]*)\}/g, "$1")
      .replace(/\\textit\{([^}]*)\}/g, "$1")
      .replace(/\\rightarrow|\\to/g, " → ")
      .replace(/\\leftarrow/g, " ← ")
      .replace(/\\rightleftharpoons/g, " ⇌ ")
      .replace(/[{}]/g, "")
      .replace(/\s+/g, " ")
      .trim();

    clean = clean.replace(
      /\b([A-Za-z)\]])_(\d+)/g,
      (_, base: string, num: string) => `${base}${toSubscripts(num)}`
    );
    return `**${clean}**`;
  });

  // Convert inline $...$ formulas
  text = text.replace(/\$([^$\n]+)\$/g, (_, expr: string) => {
    const clean = expr
      .replace(/\\text\{([^}]*)\}/g, "$1")
      .replace(/\\rightarrow|\\to/g, " → ")
      .replace(/[{}]/g, "")
      .replace(/\b([A-Za-z)\]])_(\d+)/g, (_, base: string, num: string) =>
        `${base}${toSubscripts(num)}`
      )
      .trim();
    return clean;
  });

  // Normalize plain chemical formulas in prose (e.g., H2O -> H₂O, CO2 -> CO₂)
  text = text.replace(
    /\b(H2O|CO2|O2|O3|C6H12O6|ATP|NADPH|H2O2|NaCl|Ca2\+|K\+|Mg2\+)\b/g,
    (formula) => {
      if (formula === "Ca2+") return "Ca²⁺";
      if (formula === "Mg2+") return "Mg²⁺";
      if (formula === "K+") return "K⁺";
      return formula.replace(/(\d+)/g, (d) => toSubscripts(d));
    }
  );

  return text;
}

export default function Home() {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [mode, setMode] = useState<"chat" | "image">("chat");
  const [persona, setPersona] = useState<Persona>("general");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed: ChatSession[] = JSON.parse(saved);
        if (Array.isArray(parsed)) setSessions(parsed);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (messages.length === 0) return;

    const currentId = activeSessionId || `chat-${Date.now()}`;
    if (!activeSessionId) setActiveSessionId(currentId);

    const firstUserMsg =
      messages.find((m) => m.role === "user")?.content?.trim() || "New Chat";
    const title =
      firstUserMsg.length > 34
        ? `${firstUserMsg.slice(0, 34)}...`
        : firstUserMsg;

    const lightweightMessages: Message[] = messages.map((m) => ({
      role: m.role,
      content: m.content,
      isError: m.isError,
    }));

    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== currentId);
      const updated = [
        {
          id: currentId,
          title,
          messages: lightweightMessages,
          updatedAt: Date.now(),
        },
        ...filtered,
      ].slice(0, 25);

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      } catch {
        // Ignore quota errors
      }
      return updated;
    });
  }, [messages, activeSessionId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

  const stopSpeaking = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingIndex(null);
  };

  const toggleSpeak = (text: string, index: number) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      alert("Text-to-speech is not supported in this browser.");
      return;
    }

    if (speakingIndex === index) {
      stopSpeaking();
      return;
    }

    window.speechSynthesis.cancel();
    const cleanText = formatReadableMarkdown(text).replace(/[#*_`>-]/g, " ");
    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.onend = () => setSpeakingIndex(null);
    utterance.onerror = () => setSpeakingIndex(null);
    setSpeakingIndex(index);
    window.speechSynthesis.speak(utterance);
  };

  const copyText = async (text: string, index: number) => {
    try {
      await navigator.clipboard.writeText(formatReadableMarkdown(text));
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 1500);
    } catch {
      alert("Could not copy text.");
    }
  };

  const exportChat = () => {
    if (messages.length === 0) return;
    const md = messages
      .map(
        (m) =>
          `### ${m.role === "user" ? "You" : "Divyanshu AI"}\n\n${formatReadableMarkdown(
            m.content
          )}`
      )
      .join("\n\n---\n\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `divyanshu-ai-chat-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const startNewChat = () => {
    stopSpeaking();
    setActiveSessionId("");
    setMessages([]);
    setAttachments([]);
    setMode("chat");
    setSidebarOpen(false);
  };

  const loadSession = (session: ChatSession) => {
    stopSpeaking();
    setActiveSessionId(session.id);
    setMessages(session.messages);
    setAttachments([]);
    setMode("chat");
    setSidebarOpen(false);
  };

  const deleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = sessions.filter((s) => s.id !== id);
    setSessions(updated);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
    if (activeSessionId === id) startNewChat();
  };

  const fileToBase64 = (file: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result as string;
        resolve(result.split(",")[1]);
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const newAttachments: Attachment[] = [];
    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        alert(`"${file.name}" exceeds the 4 MB limit.`);
        continue;
      }
      try {
        const base64 = await fileToBase64(file);
        const previewUrl =
          file.type.startsWith("image/") || file.type.startsWith("audio/")
            ? URL.createObjectURL(file)
            : undefined;
        newAttachments.push({
          mimeType: file.type || "application/octet-stream",
          data: base64,
          name: file.name,
          previewUrl,
        });
      } catch {
        alert(`Could not read "${file.name}".`);
      }
    }

    setAttachments((prev) => [...prev, ...newAttachments]);
    e.target.value = "";
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => {
      const target = prev[index];
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const toggleRecording = async () => {
    if (isRecording) {
      recognitionRef.current?.stop();
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    // In Image Mode, transcribe voice directly into the prompt box when supported
    if (mode === "image" && typeof window !== "undefined") {
      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

      if (SpeechRec) {
        try {
          const recognition = new SpeechRec();
          recognition.lang = "en-IN";
          recognition.interimResults = false;
          recognition.maxAlternatives = 1;
          recognitionRef.current = recognition;

          recognition.onresult = (event) => {
            const transcript = event.results?.[0]?.[0]?.transcript?.trim();
            if (transcript) {
              setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
            }
          };
          recognition.onerror = () => {
            setIsRecording(false);
          };
          recognition.onend = () => {
            setIsRecording(false);
          };

          recognition.start();
          setIsRecording(true);
          return;
        } catch {
          // Fall back to MediaRecorder below
        }
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;
      audioChunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      mediaRecorder.onstop = async () => {
        const mimeType = mediaRecorder.mimeType || "audio/webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });

        if (audioBlob.size > MAX_FILE_SIZE_BYTES) {
          alert("Voice clip is larger than 4 MB. Please record a shorter clip.");
        } else {
          const base64 = await fileToBase64(audioBlob);
          const previewUrl = URL.createObjectURL(audioBlob);
          setAttachments((prev) => [
            ...prev,
            {
              mimeType: mimeType.split(";")[0],
              data: base64,
              name: "voice-note.webm",
              previewUrl,
            },
          ]);
        }
        stream.getTracks().forEach((track) => track.stop());
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch {
      alert("Microphone access was denied or is unavailable.");
    }
  };

  const sendMessage = async (
    customText?: string,
    overrideMode?: "chat" | "image",
    baseHistory?: Message[]
  ) => {
    const activeMode = overrideMode ?? mode;
    const textToSend = (customText ?? input).trim();
    const currentAttachments =
      customText || baseHistory ? [] : [...attachments];

    if (!textToSend && currentAttachments.length === 0 && !baseHistory) return;
    if (isLoading) return;

    stopSpeaking();

    const updatedMessages = baseHistory
      ? baseHistory
      : [
          ...messages,
          {
            role: "user" as const,
            content: textToSend,
            attachments:
              currentAttachments.length > 0 ? currentAttachments : undefined,
          },
        ];

    setMessages(updatedMessages);
    if (!baseHistory) {
      setInput("");
      setAttachments([]);
    }
    setIsLoading(true);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: updatedMessages
            .filter((m) => !m.isError)
            .map(({ role, content, attachments: att }) => ({
              role,
              content,
              attachments: att?.map(({ mimeType, data, name }) => ({
                mimeType,
                data,
                name,
              })),
            })),
          mode: activeMode,
          persona,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Something went wrong");
      }

      setMessages((prev) => [
        ...prev,
        {
          role: "model",
          content: data.text,
          generatedImage: data.image,
        },
      ]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to connect.";
      setMessages((prev) => [
        ...prev,
        { role: "model", content: msg, isError: true },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const regenerateLast = () => {
    if (isLoading || messages.length < 2) return;
    const trimmed =
      messages[messages.length - 1].role === "model"
        ? messages.slice(0, -1)
        : messages;
    sendMessage(undefined, mode, trimmed);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage();
  };

  const bgMain = darkMode
    ? "bg-[#131314] text-[#e3e3e3]"
    : "bg-white text-[#1f1f1f]";
  const bgSurface = darkMode ? "bg-[#1e1f20]" : "bg-[#f0f4f9]";
  const bgHover = darkMode ? "hover:bg-[#2c2d2e]" : "hover:bg-[#e5ecf6]";
  const borderCol = darkMode ? "border-[#2c2d2e]" : "border-gray-100";
  const subText = darkMode ? "text-[#9aa0a6]" : "text-[#5f6368]";

  return (
    <div
      className={`flex h-screen overflow-hidden ${bgMain} selection:bg-blue-200 selection:text-black`}
    >
      {/* Chat History Sidebar */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/30 z-20 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        className={`fixed md:static inset-y-0 left-0 z-30 w-64 flex flex-col border-r ${borderCol} ${bgSurface} transition-transform duration-200 ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full md:hidden"
        }`}
      >
        <div className="p-4 flex items-center justify-between">
          <span className="text-sm font-semibold">Chat History</span>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className={`p-1.5 rounded-full ${bgHover} cursor-pointer`}
          >
            ✕
          </button>
        </div>

        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={startNewChat}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium transition-colors cursor-pointer"
          >
            <span>+ New Chat</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-2 space-y-1">
          {sessions.length === 0 ? (
            <p className={`text-xs text-center py-6 ${subText}`}>
              No saved chats yet
            </p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => loadSession(s)}
                className={`group flex items-center justify-between px-3 py-2.5 rounded-xl text-xs cursor-pointer transition-colors ${
                  activeSessionId === s.id
                    ? darkMode
                      ? "bg-[#2c2d2e] font-medium"
                      : "bg-blue-100/80 text-blue-900 font-medium"
                    : bgHover
                }`}
              >
                <span className="truncate pr-2">{s.title}</span>
                <button
                  type="button"
                  onClick={(e) => deleteSession(s.id, e)}
                  title="Delete chat"
                  className="opacity-0 group-hover:opacity-100 text-red-500 hover:text-red-600 px-1 cursor-pointer"
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Main App Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navbar */}
        <header
          className={`sticky top-0 z-10 border-b ${borderCol} ${
            darkMode ? "bg-[#131314]/90" : "bg-white/90"
          } backdrop-blur-md`}
        >
          <div className="max-w-5xl mx-auto px-2.5 sm:px-6 h-16 flex items-center justify-between gap-1.5 sm:gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen((o) => !o)}
                title="Chat History"
                className={`p-2 rounded-full ${bgHover} cursor-pointer shrink-0`}
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M3 6h18M3 12h18M3 18h18" />
                </svg>
              </button>
              <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex-shrink-0 flex items-center justify-center font-semibold text-sm text-white shadow-sm">
                D
              </div>
              <h1 className="font-medium text-sm sm:text-base tracking-tight truncate">
                Divyanshu AI
              </h1>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <select
                value={persona}
                onChange={(e) => setPersona(e.target.value as Persona)}
                title="AI Mode"
                className={`px-2 sm:px-2.5 py-1.5 rounded-full text-xs font-medium ${bgSurface} border ${borderCol} focus:outline-none cursor-pointer max-w-[100px] sm:max-w-none`}
              >
                {PERSONAS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() =>
                  setMode((m) => (m === "chat" ? "image" : "chat"))
                }
                title={mode === "image" ? "Switch to Chat Mode" : "Create Image"}
                className={`flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-full text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                  mode === "image"
                    ? "bg-blue-600 text-white shadow-sm"
                    : `${bgSurface} ${bgHover}`
                }`}
              >
                <svg
                  className="w-4 h-4 sm:w-4 sm:h-4 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <path d="m21 15-5-5L5 21" />
                </svg>
                <span className="text-xs font-medium">
                  {mode === "image" ? "Image" : "Image"}
                </span>
              </button>

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={exportChat}
                  title="Export Chat as Notes"
                  className={`p-2 rounded-full ${bgSurface} ${bgHover} cursor-pointer hidden sm:inline-flex`}
                >
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                  </svg>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                title={
                  darkMode ? "Switch to Light Mode" : "Switch to Dark Mode"
                }
                className={`p-2 rounded-full ${bgSurface} ${bgHover} cursor-pointer`}
              >
                {darkMode ? "☀️" : "🌙"}
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Chat Area */}
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
            {messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[62vh] text-center space-y-8">
                <div className="space-y-2">
                  <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight bg-gradient-to-r from-blue-600 via-indigo-500 to-cyan-500 bg-clip-text text-transparent">
                    Hello, I&apos;m Divyanshu AI
                  </h2>
                  <p className={`text-base sm:text-lg ${subText}`}>
                    How can I help you today?
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-2xl">
                  {QUICK_PROMPTS.map((item, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        if (item.isImage) setMode("image");
                        sendMessage(
                          item.prompt,
                          item.isImage ? "image" : "chat"
                        );
                      }}
                      className={`text-left p-4 rounded-2xl ${bgSurface} ${bgHover} transition-colors cursor-pointer`}
                    >
                      <p className="text-xs font-semibold text-blue-600 mb-1">
                        {item.label}
                      </p>
                      <p className={`text-sm ${subText} line-clamp-2`}>
                        {item.prompt}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-6">
                {messages.map((msg, index) => (
                  <div
                    key={index}
                    className={`flex gap-3 ${
                      msg.role === "user" ? "justify-end" : "justify-start"
                    }`}
                  >
                    {msg.role === "model" && (
                      <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex-shrink-0 flex items-center justify-center text-xs font-semibold text-white mt-0.5 shadow-sm">
                        D
                      </div>
                    )}

                    <div
                      className={`max-w-[85%] text-[15px] leading-relaxed ${
                        msg.role === "user"
                          ? `${bgSurface} rounded-3xl rounded-tr-md px-5 py-3 space-y-2.5`
                          : msg.isError
                          ? "bg-red-50 text-red-700 border border-red-200 rounded-2xl px-4 py-3 text-sm"
                          : "py-0.5 space-y-2.5"
                      }`}
                    >
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att, i) =>
                            att.mimeType.startsWith("image/") &&
                            att.previewUrl ? (
                              <img
                                key={i}
                                src={att.previewUrl}
                                alt={att.name}
                                className="max-h-52 rounded-xl object-cover border border-gray-200"
                              />
                            ) : att.mimeType.startsWith("audio/") &&
                              att.previewUrl ? (
                              <audio
                                key={i}
                                controls
                                src={att.previewUrl}
                                className="h-9 max-w-[240px]"
                              />
                            ) : (
                              <div
                                key={i}
                                className="flex items-center gap-1.5 text-xs bg-white/80 text-gray-800 px-3 py-1.5 rounded-xl border border-gray-200"
                              >
                                <span>📄</span>
                                <span className="truncate max-w-[180px]">
                                  {att.name}
                                </span>
                              </div>
                            )
                          )}
                        </div>
                      )}

                      {msg.role === "model" ? (
                        msg.isError ? (
                          <div className="flex items-start gap-2">
                            <span className="font-semibold">Error:</span>
                            <span>{msg.content}</span>
                          </div>
                        ) : (
                          <div className="space-y-2.5 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:ml-5 [&_ol]:list-decimal [&_ol]:ml-5 [&_li]:mt-1 [&_strong]:font-semibold [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_code]:bg-gray-200/70 [&_code]:text-blue-700 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs [&_pre]:bg-[#1e1f20] [&_pre]:text-gray-100 [&_pre]:p-4 [&_pre]:rounded-2xl [&_pre]:overflow-x-auto [&_pre_code]:bg-transparent [&_pre_code]:text-gray-100 [&_pre_code]:p-0">
                            <ReactMarkdown>
                              {formatReadableMarkdown(msg.content)}
                            </ReactMarkdown>
                          </div>
                        )
                      ) : (
                        msg.content && (
                          <div className="whitespace-pre-wrap">{msg.content}</div>
                        )
                      )}

                      {msg.generatedImage && (
                        <div className="pt-2 space-y-2">
                          <img
                            src={msg.generatedImage}
                            alt="Generated by Divyanshu AI"
                            className="rounded-2xl max-w-full sm:max-w-md border border-gray-200 shadow-sm"
                          />
                          <div>
                            <a
                              href={msg.generatedImage}
                              download="divyanshu-ai-image.png"
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700"
                            >
                              ⬇ Download Image
                            </a>
                          </div>
                        </div>
                      )}

                      {msg.role === "model" && !msg.isError && (
                        <div
                          className={`flex items-center gap-2 pt-1 text-xs ${subText}`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSpeak(msg.content, index)}
                            className={`px-2 py-1 rounded-lg ${bgHover} cursor-pointer`}
                            title="Read Aloud"
                          >
                            {speakingIndex === index ? "⏹ Stop" : "🔊 Listen"}
                          </button>
                          <button
                            type="button"
                            onClick={() => copyText(msg.content, index)}
                            className={`px-2 py-1 rounded-lg ${bgHover} cursor-pointer`}
                            title="Copy Response"
                          >
                            {copiedIndex === index ? "✓ Copied" : "📋 Copy"}
                          </button>
                          {index === messages.length - 1 && (
                            <button
                              type="button"
                              onClick={regenerateLast}
                              className={`px-2 py-1 rounded-lg ${bgHover} cursor-pointer`}
                              title="Regenerate Response"
                            >
                              ↻ Retry
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}

                {isLoading && (
                  <div className="flex gap-3 justify-start">
                    <div className="w-7 h-7 rounded-full bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex-shrink-0 flex items-center justify-center text-xs font-semibold text-white">
                      D
                    </div>
                    <div
                      className={`${subText} py-1.5 text-sm flex items-center gap-2.5`}
                    >
                      <span className="flex gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:-0.3s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-bounce [animation-delay:-0.15s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-bounce" />
                      </span>
                      <span className="text-xs">
                        {mode === "image" ? "Creating image..." : "Thinking..."}
                      </span>
                    </div>
                  </div>
                )}

                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </main>

        {/* Floating Input Pill */}
        <footer className="px-3 sm:px-4 pb-4 pt-2">
          <div className="max-w-3xl mx-auto space-y-2">
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 px-2">
                {attachments.map((att, index) => (
                  <div
                    key={index}
                    className={`flex items-center gap-2 ${bgSurface} border ${borderCol} rounded-xl px-3 py-1.5 text-xs`}
                  >
                    <span className="truncate max-w-[180px]">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => removeAttachment(index)}
                      className="text-gray-400 hover:text-red-500 font-bold cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {mode === "image" && (
              <div
                className={`text-xs text-center px-3 py-1.5 rounded-xl border ${
                  darkMode
                    ? "bg-blue-950/40 border-blue-800/50 text-blue-300"
                    : "bg-blue-50 border-blue-200 text-blue-700"
                }`}
              >
                🎨 <strong>Image Mode:</strong> 5 fast images/day per user. After
                that, free backup images have a ~45s cooldown.
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              className={`flex items-center gap-1.5 px-2.5 py-2 rounded-full ${bgSurface} border transition-all ${
                mode === "image"
                  ? "border-blue-400 shadow-sm"
                  : "border-transparent focus-within:border-gray-300 focus-within:shadow-md"
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept="image/*,audio/*,application/pdf,text/*"
                onChange={handleFileChange}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading || mode === "image"}
                title="Attach image, PDF, audio, or text"
                className={`p-2.5 rounded-full ${bgHover} disabled:opacity-30 transition-colors cursor-pointer`}
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>

              <button
                type="button"
                onClick={toggleRecording}
                disabled={isLoading}
                title={
                  isRecording
                    ? "Stop recording"
                    : mode === "image"
                    ? "Speak image prompt"
                    : "Record voice note"
                }
                className={`p-2.5 rounded-full transition-colors disabled:opacity-30 cursor-pointer ${
                  isRecording
                    ? "bg-red-100 text-red-600 animate-pulse"
                    : bgHover
                }`}
              >
                {isRecording ? (
                  <svg
                    className="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                ) : (
                  <svg
                    className="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />
                  </svg>
                )}
              </button>

              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  mode === "image"
                    ? "Describe the image (or tap mic to speak)..."
                    : "Ask Divyanshu AI"
                }
                className="flex-1 bg-transparent px-2 py-2 text-sm sm:text-[15px] focus:outline-none"
              />

              <button
                type="submit"
                disabled={
                  isLoading || (!input.trim() && attachments.length === 0)
                }
                className="p-2.5 rounded-full bg-blue-600 hover:bg-blue-700 text-white transition-all disabled:opacity-30 disabled:bg-gray-400 cursor-pointer"
              >
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" />
                </svg>
              </button>
            </form>

            <p className={`text-[11px] text-center ${subText}`}>
              Divyanshu AI can make mistakes, so double-check important info.
            </p>
          </div>
        </footer>
      </div>
    </div>
  );
}