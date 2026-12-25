import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

interface Attachment {
  mimeType: string; // e.g. "image/png", "application/pdf", "audio/mp3"
  data: string; // Base64 string WITHOUT the "data:...;base64," prefix
  name?: string;
}

interface IncomingMessage {
  role: "user" | "model";
  content: string;
  attachments?: Attachment[];
}

export async function POST(req: NextRequest) {
  try {
    const { messages, mode }: { messages: IncomingMessage[]; mode?: "chat" | "image" } =
      await req.json();

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: "Messages array is required" },
        { status: 400 }
      );
    }

    // 1. IMAGE GENERATION MODE
    if (mode === "image") {
      const lastPrompt = messages[messages.length - 1]?.content?.trim();
      if (!lastPrompt) {
        return NextResponse.json(
          { error: "Please provide a prompt to generate an image." },
          { status: 400 }
        );
      }

      const imgResponse = await ai.models.generateImages({
        model: "imagen-3.0-generate-002",
        prompt: lastPrompt,
        config: {
          numberOfImages: 1,
          outputMimeType: "image/jpeg",
          aspectRatio: "1:1",
        },
      });

      const base64Image = imgResponse.generatedImages?.[0]?.image?.imageBytes;
      if (!base64Image) {
        return NextResponse.json(
          { error: "Could not generate an image for that prompt." },
          { status: 500 }
        );
      }

      return NextResponse.json({
        text: `Here is the generated image for: **${lastPrompt}**`,
        image: `data:image/jpeg;base64,${base64Image}`,
      });
    }

    // 2. MULTIMODAL CHAT MODE (Text + Files + Images + Audio)
    const contents = messages.map((m) => {
      const parts: any[] = [];

      // Attach any uploaded files or audio recordings
      if (m.attachments && Array.isArray(m.attachments)) {
        for (const file of m.attachments) {
          if (file.data && file.mimeType) {
            parts.push({
              inlineData: {
                mimeType: file.mimeType,
                data: file.data,
              },
            });
          }
        }
      }

      // Add text content (even if empty, provide a fallback prompt when files/audio are sent)
      if (m.content && m.content.trim().length > 0) {
        parts.push({ text: m.content });
      } else if (parts.length > 0) {
        parts.push({ text: "Please analyze the attached file or audio." });
      }

      return {
        role: m.role === "user" ? "user" : "model",
        parts,
      };
    });

    // Helper with 1 automatic retry for temporary 503 demand spikes
    const generateWithRetry = async () => {
      try {
        return await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents,
          config: {
            systemInstruction:
              "You are Divyanshu AI, a brilliant, helpful, and concise personal AI assistant.",
            temperature: 0.7,
          },
        });
      } catch (err: any) {
        if (err?.status === 503 || err?.message?.includes("503")) {
          await new Promise((r) => setTimeout(r, 1500));
          return await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents,
            config: {
              systemInstruction:
                "You are Divyanshu AI, a brilliant, helpful, and concise personal AI assistant.",
              temperature: 0.7,
            },
          });
        }
        throw err;
      }
    };

    const response = await generateWithRetry();

    return NextResponse.json({ text: response.text });
  } catch (error: any) {
    console.error("Gemini API Error:", error);
    const status = error?.status === 503 ? 503 : 500;
    const message =
      status === 503
        ? "Divyanshu AI is experiencing high traffic right now. Please try again in a few seconds."
        : error?.message || "Failed to generate response";

    return NextResponse.json({ error: message }, { status });
  }
}