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
  { label: "Explain a concept", prompt: "Explain photosynthesis simply with key steps." },
  { label: "Write clean code", prompt: "Write a clean Python script to rename files in a folder." },
  { label: "Summarize notes", prompt: "Help me structure study notes for an upcoming exam." },
  { label: "Generate an image", prompt: "A futuristic glowing bioluminescent forest at night", isImage: true },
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
              name: `voice-note.webm`,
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
      attachments: currentAttachments.length > 0 ? currentAttachments : undefined,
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
    <div className="flex flex-col h-screen bg-[#09090b] text-zinc-100 selection:bg-indigo-500/30">
      {/* Top Navbar */}
      <header className="sticky top-0 z-10 border-b border-zinc-800/80 bg-[#09090b]/80 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 via-blue-600 to-cyan-500 flex items-center justify-center font-bold text-white shadow-lg shadow-indigo-500/20">
              D
            </div>
            <div>
              <h1 className="font-semibold text-sm sm:text-base tracking-tight text-white">
                Divyanshu AI
              </h1>
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>Online</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMode((m) => (m === "chat" ? "image" : "chat"))}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all cursor-pointer ${
                mode === "image"
                  ? "bg-purple-500/20 border-purple-500/60 text-purple-200 shadow-sm shadow-purple-500/20"
                  : "bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white"
              }`}
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-5-5L5 21" />
              </svg>
              <span>{mode === "image" ? "Image Mode ON" : "Generate Image"}</span>
            </button>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={clearChat}
                title="New Chat"
                className="p-2 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M3 6h18M8 6V4h8v2m-9 0v14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V6" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Full-width Scrollable Chat Area */}
      <main className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
          {messages.length === 0 ? (
            /* Empty Welcome State */
            <div className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-8">
              <div className="space-y-3">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500 via-blue-600 to-cyan-500 flex items-center justify-center text-2xl font-bold text-white shadow-xl shadow-indigo-500/25">
                  D
                </div>
                <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                  How can I help you today?
                </h2>
                <p className="text-sm text-zinc-400 max-w-md mx-auto">
                  Chat, upload images or PDFs, send voice notes, or switch to Image Mode to create visuals.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-xl">
                {QUICK_PROMPTS.map((item, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (item.isImage) setMode("image");
                      sendMessage(item.prompt, item.isImage ? "image" : "chat");
                    }}
                    className="text-left p-4 rounded-2xl bg-zinc-900/70 hover:bg-zinc-800/80 border border-zinc-800 hover:border-zinc-700 transition-all group cursor-pointer"
                  >
                    <p className="text-xs font-semibold text-indigo-400 group-hover:text-indigo-300 mb-1">
                      {item.label}
                    </p>
                    <p className="text-xs text-zinc-400 line-clamp-2">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            /* Chat Messages */
            <div className="space-y-6">
              {messages.map((msg, index) => (
                <div
                  key={index}
                  className={`flex gap-3 ${
                    msg.role === "user" ? "justify-end" : "justify-start"
                  }`}
                >
                  {msg.role === "model" && (
                    <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-500 flex-shrink-0 flex items-center justify-center text-xs font-bold text-white mt-0.5">
                      D
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                      msg.role === "user"
                        ? "bg-indigo-600 text-white rounded-br-sm shadow-md shadow-indigo-950/40 space-y-2.5"
                        : msg.isError
                        ? "bg-red-950/40 text-red-200 border border-red-900/60 rounded-bl-sm"
                        : "bg-zinc-900/90 text-zinc-200 border border-zinc-800/90 rounded-bl-sm space-y-2.5"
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
                              className="max-h-52 rounded-xl object-cover border border-white/15"
                            />
                          ) : att.mimeType.startsWith("audio/") && att.previewUrl ? (
                            <audio
                              key={i}
                              controls
                              src={att.previewUrl}
                              className="h-9 max-w-[240px] rounded-lg"
                            />
                          ) : (
                            <div
                              key={i}
                              className="flex items-center gap-1.5 text-xs bg-black/25 px-2.5 py-1.5 rounded-lg border border-white/15"
                            >
                              <span>📄</span>
                              <span className="truncate max-w-[180px]">{att.name}</span>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    {/* Message Text */}
                    {msg.role === "model" ? (
                      msg.isError ? (
                        <div className="flex items-start gap-2 text-xs sm:text-sm">
                          <span className="font-semibold text-red-400">Error:</span>
                          <span>{msg.content}</span>
                        </div>
                      ) : (
                        <div className="space-y-2.5 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:ml-5 [&_ol]:list-decimal [&_ol]:ml-5 [&_li]:mt-1 [&_strong]:text-white [&_strong]:font-semibold [&_h1]:text-base [&_h1]:font-bold [&_h1]:text-white [&_h2]:text-sm [&_h2]:font-bold [&_h2]:text-white [&_h3]:text-sm [&_h3]:font-semibold [&_code]:bg-zinc-800 [&_code]:text-indigo-300 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs [&_pre]:bg-zinc-950 [&_pre]:p-3 [&_pre]:rounded-xl [&_pre]:overflow-x-auto [&_pre]:border [&_pre]:border-zinc-800">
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
                          className="rounded-xl max-w-full border border-zinc-700/80 shadow-lg"
                        />
                        <a
                          href={msg.generatedImage}
                          download="divyanshu-ai-image.png"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-400 hover:text-indigo-300 transition-colors"
                        >
                          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3" />
                          </svg>
                          Download Image
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {isLoading && (
                <div className="flex gap-3 justify-start">
                  <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-indigo-500 to-cyan-500 flex-shrink-0 flex items-center justify-center text-xs font-bold text-white">
                    D
                  </div>
                  <div className="bg-zinc-900 border border-zinc-800 text-zinc-400 rounded-2xl rounded-bl-sm px-4 py-3 text-sm flex items-center gap-2.5">
                    <span className="flex gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:-0.3s]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce [animation-delay:-0.15s]" />
                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-bounce" />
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

      {/* Floating Bottom Composer */}
      <footer className="p-3 sm:p-4 bg-gradient-to-t from-[#09090b] via-[#09090b] to-transparent">
        <div className="max-w-3xl mx-auto space-y-2">
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 px-1">
              {attachments.map((att, index) => (
                <div
                  key={index}
                  className="flex items-center gap-2 bg-zinc-900 border border-zinc-700/80 rounded-xl px-3 py-1.5 text-xs text-zinc-200"
                >
                  <span className="truncate max-w-[180px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(index)}
                    className="text-zinc-400 hover:text-red-400 font-bold cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className={`flex items-center gap-1.5 p-1.5 rounded-2xl bg-zinc-900/95 border transition-colors shadow-xl ${
              mode === "image"
                ? "border-purple-500/50 focus-within:border-purple-400"
                : "border-zinc-800 focus-within:border-indigo-500/70"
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
              className="p-2.5 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800 disabled:opacity-30 transition-colors cursor-pointer"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
              </svg>
            </button>

            <button
              type="button"
              onClick={toggleRecording}
              disabled={isLoading || mode === "image"}
              title={isRecording ? "Stop recording" : "Record voice note"}
              className={`p-2.5 rounded-xl transition-colors disabled:opacity-30 cursor-pointer ${
                isRecording
                  ? "bg-red-500/20 text-red-400 animate-pulse"
                  : "text-zinc-400 hover:text-white hover:bg-zinc-800"
              }`}
            >
              {isRecording ? (
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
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
                  ? "Describe the image to generate..."
                  : "Ask Divyanshu AI anything..."
              }
              className="flex-1 bg-transparent px-2 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none"
            />

            <button
              type="submit"
              disabled={isLoading || (!input.trim() && attachments.length === 0)}
              className={`p-2.5 rounded-xl text-white transition-all disabled:opacity-30 cursor-pointer ${
                mode === "image"
                  ? "bg-purple-600 hover:bg-purple-500"
                  : "bg-indigo-600 hover:bg-indigo-500"
              }`}
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" />
              </svg>
            </button>
          </form>
        </div>
      </footer>
    </div>
  );
}