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

const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB

const QUICK_PROMPTS = [
  {
    label: "Explain a concept",
    prompt: "Explain photosynthesis simply with key steps.",
  },
  {
    label: "Latest news",
    prompt: "What are the top news headlines in India today?",
  },
  {
    label: "Study helper",
    prompt: "Help me structure revision notes for an upcoming exam.",
  },
  {
    label: "Create an image",
    prompt: "A futuristic glowing bioluminescent forest at night",
    isImage: true,
  },
];

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [mode, setMode] = useState<"chat" | "image">("chat");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [isRecording, setIsRecording] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isLoading]);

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
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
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
    overrideMode?: "chat" | "image"
  ) => {
    const activeMode = overrideMode ?? mode;
    const textToSend = (customText ?? input).trim();
    const currentAttachments = customText ? [] : [...attachments];

    if (!textToSend && currentAttachments.length === 0) return;
    if (isLoading) return;

    const userMessage: Message = {
      role: "user",
      content: textToSend,
      attachments:
        currentAttachments.length > 0 ? currentAttachments : undefined,
    };

    const updatedMessages = [...messages, userMessage];
    setMessages(updatedMessages);
    setInput("");
    setAttachments([]);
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    sendMessage();
  };

  const clearChat = () => {
    setMessages([]);
    setAttachments([]);
    setMode("chat");
  };

  return (
    <div className="flex flex-col h-screen bg-white text-[#1f1f1f] selection:bg-blue-100">
      {/* Top Navbar */}
      <header className="sticky top-0 z-10 bg-white/90 backdrop-blur-md border-b border-gray-100">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-600 via-indigo-500 to-cyan-400 flex items-center justify-center font-semibold text-sm text-white shadow-sm">
              D
            </div>
            <div className="flex items-center gap-2">
              <h1 className="font-medium text-base sm:text-lg tracking-tight text-[#1f1f1f]">
                Divyanshu AI
              </h1>
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Online
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMode((m) => (m === "chat" ? "image" : "chat"))}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                mode === "image"
                  ? "bg-blue-600 border-blue-600 text-white shadow-sm"
                  : "bg-[#f0f4f9] border-transparent text-[#444746] hover:bg-[#e5ecf6]"
              }`}
            >
              <svg
                className="w-3.5 h-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-5-5L5 21" />
              </svg>
              <span>{mode === "image" ? "Image Mode ON" : "Create Image"}</span>
            </button>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={clearChat}
                title="New Chat"
                className="flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[#f0f4f9] text-[#444746] hover:bg-[#e5ecf6] transition-colors cursor-pointer"
              >
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
                <span className="hidden sm:inline">New Chat</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Scrollable Chat Area */}
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
          {messages.length === 0 ? (
            /* Gemini-style Welcome Screen */
            <div className="flex flex-col items-center justify-center min-h-[62vh] text-center space-y-8">
              <div className="space-y-2">
                <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight bg-gradient-to-r from-blue-600 via-indigo-500 to-cyan-500 bg-clip-text text-transparent">
                  Hello, I&apos;m Divyanshu AI
                </h2>
                <p className="text-base sm:text-lg text-[#5f6368]">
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
                      sendMessage(item.prompt, item.isImage ? "image" : "chat");
                    }}
                    className="text-left p-4 rounded-2xl bg-[#f0f4f9] hover:bg-[#e5ecf6] transition-colors cursor-pointer"
                  >
                    <p className="text-xs font-semibold text-blue-600 mb-1">
                      {item.label}
                    </p>
                    <p className="text-sm text-[#444746] line-clamp-2">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Conversation Stream */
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
                        ? "bg-[#f0f4f9] text-[#1f1f1f] rounded-3xl rounded-tr-md px-5 py-3 space-y-2.5"
                        : msg.isError
                        ? "bg-red-50 text-red-700 border border-red-200 rounded-2xl px-4 py-3 text-sm"
                        : "text-[#1f1f1f] py-0.5 space-y-2.5"
                    }`}
                  >
                    {/* User Attachments */}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {msg.attachments.map((att, i) =>
                          att.mimeType.startsWith("image/") && att.previewUrl ? (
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
                              className="flex items-center gap-1.5 text-xs bg-white px-3 py-1.5 rounded-xl border border-gray-200 text-[#444746]"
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

                    {/* Message Text */}
                    {msg.role === "model" ? (
                      msg.isError ? (
                        <div className="flex items-start gap-2">
                          <span className="font-semibold">Error:</span>
                          <span>{msg.content}</span>
                        </div>
                      ) : (
                        <div className="space-y-2.5 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:ml-5 [&_ol]:list-decimal [&_ol]:ml-5 [&_li]:mt-1 [&_strong]:text-gray-900 [&_strong]:font-semibold [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:text-base [&_h2]:font-semibold [&_h3]:text-sm [&_h3]:font-semibold [&_code]:bg-gray-100 [&_code]:text-blue-700 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs [&_pre]:bg-[#1e1f20] [&_pre]:text-gray-100 [&_pre]:p-4 [&_pre]:rounded-2xl [&_pre]:overflow-x-auto [&_pre_code]:bg-transparent [&_pre_code]:text-gray-100 [&_pre_code]:p-0">
                          <ReactMarkdown>{msg.content}</ReactMarkdown>
                        </div>
                      )
                    ) : (
                      msg.content && (
                        <div className="whitespace-pre-wrap">{msg.content}</div>
                      )
                    )}

                    {/* Generated Image */}
                    {msg.generatedImage && (
                      <div className="pt-2 space-y-2">
                        <img
                          src={msg.generatedImage}
                          alt="Generated by Divyanshu AI"
                          className="rounded-2xl max-w-full sm:max-w-md border border-gray-200 shadow-sm bg-gray-50"
                        />
                        <div>
                          <a
                            href={msg.generatedImage}
                            target="_blank"
                            rel="noopener noreferrer"
                            download="divyanshu-ai-image.png"
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700 transition-colors"
                          >
                            <svg
                              className="w-3.5 h-3.5"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                            >
                              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                            </svg>
                            Open / Download Image
                          </a>
                        </div>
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
                  <div className="text-[#5f6368] py-1.5 text-sm flex items-center gap-2.5">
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

      {/* Gemini-Style Floating Input Pill */}
      <footer className="px-3 sm:px-4 pb-4 pt-2 bg-white">
        <div className="max-w-3xl mx-auto space-y-2">
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-2">
              {attachments.map((att, index) => (
                <div
                  key={index}
                  className="flex items-center gap-2 bg-[#f0f4f9] border border-gray-200 rounded-xl px-3 py-1.5 text-xs text-[#444746]"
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

          <form
            onSubmit={handleSubmit}
            className={`flex items-center gap-1.5 px-2.5 py-2 rounded-full bg-[#f0f4f9] border transition-all ${
              mode === "image"
                ? "border-blue-400 bg-blue-50/40 shadow-sm"
                : "border-transparent focus-within:bg-white focus-within:border-gray-300 focus-within:shadow-md"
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
              className="p-2.5 rounded-full text-[#444746] hover:bg-gray-200/70 disabled:opacity-30 transition-colors cursor-pointer"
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
              disabled={isLoading || mode === "image"}
              title={isRecording ? "Stop recording" : "Record voice note"}
              className={`p-2.5 rounded-full transition-colors disabled:opacity-30 cursor-pointer ${
                isRecording
                  ? "bg-red-100 text-red-600 animate-pulse"
                  : "text-[#444746] hover:bg-gray-200/70"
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
                  ? "Describe the image you want to create..."
                  : "Ask Divyanshu AI"
              }
              className="flex-1 bg-transparent px-2 py-2 text-sm sm:text-[15px] text-[#1f1f1f] placeholder-[#5f6368] focus:outline-none"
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

          <p className="text-[11px] text-center text-[#5f6368]">
            Divyanshu AI can make mistakes, so double-check important info.
          </p>
        </div>
      </footer>
    </div>
  );
}