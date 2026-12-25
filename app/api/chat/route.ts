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
  const raw = error instanceof Error ? error.message : String(error || "Something went wrong");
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
    }: { messages: IncomingMessage[]; mode?: "chat" | "image" } = await req.json();

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: "Messages array is required" },
        { status: 400 }
      );
    }

    // 1. IMAGE GENERATION MODE (AI Studio compatible via generateContent)
    if (mode === "image") {
      const lastPrompt = messages[messages.length - 1]?.content?.trim();
      if (!lastPrompt) {
        return NextResponse.json(
          { error: "Please describe the image you want to create." },
          { status: 400 }
        );
      }

      const imageModels = [
        "gemini-2.5-flash-image",
        "gemini-2.0-flash-exp-image-generation",
      ];

      let lastErr: unknown = null;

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
        } catch (err) {
          lastErr = err;
        }
      }

      return NextResponse.json(
        {
          error:
            formatErrorMessage(lastErr) ||
            "Image generation is not enabled on this API key tier right now.",
        },
        { status: 500 }
      );
    }

    // 2. MULTIMODAL CHAT MODE (Text + Images + PDFs + Audio)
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

    const generateWithRetry = async () => {
      try {
        return await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents,
          config: {
            systemInstruction:
              "You are Divyanshu AI, a brilliant, helpful, and concise personal AI assistant.",
            temperature: 0.7,
          },
        });
      } catch (err: unknown) {
        const msg = formatErrorMessage(err);
        if (msg.includes("503") || msg.toLowerCase().includes("overloaded")) {
          await new Promise((r) => setTimeout(r, 1500));
          return await ai.models.generateContent({
            model: "gemini-3.5-flash-lite",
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
    return NextResponse.json({ text: response.text || "No response generated." });
  } catch (error: unknown) {
    console.error("Gemini API Error:", error);
    return NextResponse.json(
      { error: formatErrorMessage(error) },
      { status: 500 }
    );
  }
}