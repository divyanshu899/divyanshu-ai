import { GoogleGenAI } from "@google/genai";
import { NextRequest, NextResponse } from "next/server";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

interface Attachment {
  mimeType: string;
  data: string;
  name?: string;
}

interface IncomingMessage {
  role: "user" | "model";
  content: string;
  attachments?: Attachment[];
}

function formatErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : String(error || "Something went wrong");
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not JSON, return raw string
  }
  return raw;
}

export async function POST(req: NextRequest) {
  try {
    const {
      messages,
      mode,
    }: { messages: IncomingMessage[]; mode?: "chat" | "image" } =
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
          { error: "Please describe the image you want to create." },
          { status: 400 }
        );
      }

      // Try Google's current image models first (works automatically if billing is enabled)
      const imageModels = [
        "gemini-3.1-flash-lite-image",
        "gemini-nano-banana-3",
      ];

      for (const modelName of imageModels) {
        try {
          const imgResponse = await ai.models.generateContent({
            model: modelName,
            contents: lastPrompt,
            config: {
              responseModalities: ["TEXT", "IMAGE"],
            },
          });

          const parts = imgResponse.candidates?.[0]?.content?.parts ?? [];
          const imagePart = parts.find(
            (p: { inlineData?: { data?: string; mimeType?: string } }) =>
              p.inlineData?.data
          );
          const textPart = parts.find(
            (p: { text?: string }) => typeof p.text === "string"
          );

          if (imagePart?.inlineData?.data) {
            const mimeType = imagePart.inlineData.mimeType || "image/png";
            return NextResponse.json({
              text:
                textPart?.text?.trim() ||
                `Generated image for: **${lastPrompt}**`,
              image: `data:${mimeType};base64,${imagePart.inlineData.data}`,
            });
          }
        } catch {
          // Continue to next model / free fallback
        }
      }

      // Free fallback (no API key required) when Gemini API is on the free tier
      const seed = Math.floor(Math.random() * 1000000);
      const imageUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(
        lastPrompt
      )}?width=768&height=768&seed=${seed}&nologo=true`;

      return NextResponse.json({
        text: `Here is your generated image for: **${lastPrompt}**`,
        image: imageUrl,
      });
    }

    // 2. MULTIMODAL CHAT MODE (Text + Images + PDFs + Audio + Live Web Search)
    const contents = messages.map((m) => {
      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];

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

    const systemInstruction =
      "You are Divyanshu AI, a brilliant, helpful, and concise personal AI assistant.";

    const generateResponse = async () => {
      try {
        // First try with Google Search enabled for real-time news & info
        return await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents,
          config: {
            systemInstruction,
            temperature: 0.7,
            tools: [{ googleSearch: {} }],
          },
        });
      } catch {
        // Fallback without search tool (handles audio/file edge cases or temporary spikes)
        await new Promise((r) => setTimeout(r, 800));
        return await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents,
          config: {
            systemInstruction,
            temperature: 0.7,
          },
        });
      }
    };

    const response = await generateResponse();
    return NextResponse.json({ text: response.text || "No response generated." });
  } catch (error: unknown) {
    console.error("Gemini API Error:", error);
    return NextResponse.json(
      { error: formatErrorMessage(error) },
      { status: 500 }
    );
  }
}