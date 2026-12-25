"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";

interface Attachment {
  mimeType: string;
  data: string; // Base64 without prefix
  name: string;
  previewUrl?: string; // Local preview for images/audio
}

interface Message {
  role: "user" | "model";
  content: string;
  attachments?: Attachment[];
  generatedImage?: string; // data:image/jpeg;base64,...
}

const MAX_FILE_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB limit for Vercel serverless requests

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([
    {
      role: "model",
      content: "Hey there! 👋 I'm Divyanshu AI. How can I help you today?",
    },
  ]);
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
        const base64 = result.split(",")[1];
        resolve(base64);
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
        alert(`"${file.name}" is larger than 4 MB. Please upload a smaller file.`);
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
          alert("Recording is larger than 4 MB. Please record a shorter clip.");
        } else {
          const base64 = await fileToBase64(audioBlob);
          const previewUrl = URL.createObjectURL(audioBlob);
          setAttachments((prev) => [
            ...prev,
            {
              mimeType: mimeType.split(";")[0],
              data: base64,
              name: `voice-note-${Date.now()}.webm`,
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

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const hasContent = input.trim().length > 0 || attachments.length > 0;
    if (!hasContent || isLoading) return;

    const currentAttachments = [...attachments];
    const userMessage: Message = {
      role: "user",
      content: input.trim(),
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
          messages: updatedMessages.map(({ role, content, attachments: att }) => ({
            role,
            content,
            attachments: att?.map(({ mimeType, data, name }) => ({
              mimeType,
              data,
              name,
            })),
          })),
          mode,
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
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        { role: "model", content: `⚠️ Error: ${err.message}` },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-screen bg-[#0f1117] text-gray-100">
      <header className="flex items-center justify-between px-6 py-4 border-b border-gray-800 bg-[#161922]">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center font-bold text-white shadow-md shadow-blue-500/20">
            D
          </div>
          <div>
            <h1 className="font-semibold text-sm tracking-wide">Divyanshu AI</h1>
            <p className="text-xs text-emerald-400">
              ● Online (Divyanshu Artificial Intelligence)
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMode((m) => (m === "chat" ? "image" : "chat"))}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
            mode === "image"
              ? "bg-purple-600 border-purple-500 text-white"
              : "bg-[#0f1117] border-gray-700 text-gray-300 hover:border-gray-500"
          }`}
        >
          {mode === "image" ? "🎨 Image Mode: ON" : "🎨 Generate Image"}
        </button>
      </header>

      <main className="flex-1 overflow-y-auto px-4 py-6 max-w-3xl w-full mx-auto space-y-4">
        {messages.map((msg, index) => (
          <div
            key={index}
            className={`flex ${
              msg.role === "user" ? "justify-end" : "justify-start"
            }`}
          >
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                msg.role === "user"
                  ? "bg-blue-600 text-white rounded-br-none whitespace-pre-wrap space-y-2"
                  : "bg-[#1c202d] text-gray-200 border border-gray-800 rounded-bl-none shadow-sm space-y-2"
              }`}
            >
              {/* User attachments preview */}
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-1">
                  {msg.attachments.map((att, i) =>
                    att.mimeType.startsWith("image/") && att.previewUrl ? (
                      <img
                        key={i}
                        src={att.previewUrl}
                        alt={att.name}
                        className="max-h-48 rounded-lg object-cover border border-white/20"
                      />
                    ) : att.mimeType.startsWith("audio/") && att.previewUrl ? (
                      <audio
                        key={i}
                        controls
                        src={att.previewUrl}
                        className="h-8 max-w-full"
                      />
                    ) : (
                      <div
                        key={i}
                        className="text-xs bg-black/25 px-2.5 py-1.5 rounded-lg border border-white/15"
                      >
                        📄 {att.name}
                      </div>
                    )
                  )}
                </div>
              )}

              {/* Message text */}
              {msg.role === "model" ? (
                <div className="space-y-2 [&_p]:leading-relaxed [&_ul]:list-disc [&_ul]:ml-5 [&_ol]:list-decimal [&_ol]:ml-5 [&_li]:mt-1 [&_strong]:text-white [&_strong]:font-semibold [&_h1]:text-base [&_h1]:font-bold [&_h2]:text-sm [&_h2]:font-bold [&_h3]:text-sm [&_h3]:font-semibold [&_code]:bg-gray-800 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-xs">
                  <ReactMarkdown>{msg.content}</ReactMarkdown>
                </div>
              ) : (
                msg.content && <div>{msg.content}</div>
              )}

              {/* Generated image output */}
              {msg.generatedImage && (
                <div className="pt-2 space-y-2">
                  <img
                    src={msg.generatedImage}
                    alt="Generated by Divyanshu AI"
                    className="rounded-xl max-w-full border border-gray-700"
                  />
                  <a
                    href={msg.generatedImage}
                    download="divyanshu-ai-image.jpg"
                    className="inline-block text-xs text-blue-400 hover:underline"
                  >
                    ⬇ Download Image
                  </a>
                </div>
              )}
            </div>
          </div>
        ))}

        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-[#1c202d] text-gray-400 border border-gray-800 rounded-2xl rounded-bl-none px-4 py-3 text-sm flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span>
              {mode === "image" ? "Generating image..." : "Thinking..."}
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </main>

      <footer className="p-4 border-t border-gray-800 bg-[#161922]">
        <div className="max-w-3xl mx-auto space-y-2">
          {/* Queued attachments preview bar */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachments.map((att, index) => (
                <div
                  key={index}
                  className="flex items-center gap-2 bg-[#0f1117] border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-gray-200"
                >
                  <span className="truncate max-w-[160px]">
                    {att.mimeType.startsWith("image/")
                      ? "🖼️"
                      : att.mimeType.startsWith("audio/")
                      ? "🎤"
                      : "📄"}{" "}
                    {att.name}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(index)}
                    className="text-gray-400 hover:text-red-400 font-bold"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleSend} className="flex items-center gap-2">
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
              title="Upload image, PDF, audio, or text file"
              className="bg-[#0f1117] hover:bg-gray-800 disabled:opacity-40 border border-gray-700 text-gray-200 px-3 py-3 rounded-xl text-sm transition-colors"
            >
              📎
            </button>

            <button
              type="button"
              onClick={toggleRecording}
              disabled={isLoading || mode === "image"}
              title={isRecording ? "Stop recording" : "Record voice message"}
              className={`border px-3 py-3 rounded-xl text-sm transition-colors disabled:opacity-40 ${
                isRecording
                  ? "bg-red-600 border-red-500 text-white animate-pulse"
                  : "bg-[#0f1117] hover:bg-gray-800 border-gray-700 text-gray-200"
              }`}
            >
              {isRecording ? "⏹" : "🎤"}
            </button>

            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                mode === "image"
                  ? "Describe the image you want to create..."
                  : "Message Divyanshu AI..."
              }
              className="flex-1 bg-[#0f1117] border border-gray-700 rounded-xl px-4 py-3 text-sm text-gray-100 placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors"
            />

            <button
              type="submit"
              disabled={
                isLoading || (!input.trim() && attachments.length === 0)
              }
              className={`disabled:opacity-50 text-white px-5 py-3 rounded-xl font-medium text-sm transition-colors ${
                mode === "image"
                  ? "bg-purple-600 hover:bg-purple-500"
                  : "bg-blue-600 hover:bg-blue-500"
              }`}
            >
              {mode === "image" ? "Create" : "Send"}
            </button>
          </form>
        </div>
      </footer>
    </div>
  );
}