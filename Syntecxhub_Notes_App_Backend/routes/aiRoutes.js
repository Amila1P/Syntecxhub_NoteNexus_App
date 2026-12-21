const router = require("express").Router();
const { GoogleGenAI, Type } = require("@google/genai");
const authMiddleware = require("../middleware/authMiddleware");

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const GEMINI_MODEL = process.env.GEMINI_MODEL;

router.use(authMiddleware);

// shared helper function to reuse for all AI endpoints
async function generateStructuredJson(contents, responseSchema) {
  const config = {
    responseMimeType: "application/json",
    ...(responseSchema ? { responseSchema } : {}),
  };

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents,
    config,
  });

  const rawText = (response.text || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  if (!rawText) {
    throw new Error("Empty response from Gemini API");
  }

  return JSON.parse(rawText);
}

router.post("/generate-note", async (req, res) => {
  try {
    const cleanPrompt =
      typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";

    if (!cleanPrompt) {
      return res.status(400).json({ msg: "Prompt is required" });
    }

    const systemPrompt = `You are a helpful note-taking assistant for an app called NoteNex.
Generate a well-structured, concise, and useful note based on the user's prompt.
Reply in the same language as the user's prompt (Sinhala or English).
Return ONLY a valid JSON object with exactly two keys: "title" (short, clear title) and "content" (well-formatted note body using plain text and bullet points if helpful).`;

    const generatedNote = await generateStructuredJson(
      `${systemPrompt}\n\nUser Prompt: ${cleanPrompt}`,
      {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          content: { type: Type.STRING },
        },
        required: ["title", "content"],
      },
    );

    return res.json({
      title:
        typeof generatedNote.title === "string" && generatedNote.title.trim()
          ? generatedNote.title
          : "AI Generated Note",
      content:
        typeof generatedNote.content === "string" ? generatedNote.content : "",
    });
  } catch (error) {
    console.error("Gemini Generate Note Error:", error);
    return res.status(500).json({ msg: "Failed to generate note with AI" });
  }
});

router.post("/summarize", async (req, res) => {
  try {
    const title =
      typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const cleanContent =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";

    if (cleanContent.length < 20) {
      return res.status(400).json({
        msg: "Note content is too short to summarize (minimum 20 characters).",
      });
    }

    const prompt = `Summarize the following note clearly and extract the most important key points.
Respond in the same language as the note (for example, Sinhala or English).
Keep the summary concise (2-3 sentences) and provide 3 to 5 short, useful key points.

Title: ${title || "Untitled"}
Content:
${cleanContent}`;

    const parsed = await generateStructuredJson(prompt, {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        keyPoints: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: ["summary", "keyPoints"],
    });

    return res.json({
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
      keyPoints: Array.isArray(parsed.keyPoints) ? parsed.keyPoints : [],
    });
  } catch (error) {
    console.error("AI Summarize Error:", error);
    return res.status(500).json({
      msg: "Failed to summarize note. Please try again.",
    });
  }
});

const TONE_INSTRUCTIONS = {
  professional:
    "Use a clear, polite, well-structured professional tone suitable for work, emails, or documentation.",
  casual:
    "Use a friendly, relaxed, natural conversational tone while keeping the writing clean and easy to read.",
  concise:
    "Make the note brief, direct, and easy to scan—remove filler words and repetition without losing important facts.",
};

router.post("/polish", async (req, res) => {
  try {
    const cleanContent =
      typeof req.body?.content === "string" ? req.body.content.trim() : "";

    const rawTone =
      typeof req.body?.tone === "string"
        ? req.body.tone.trim().toLowerCase()
        : "professional";

    const selectedTone = Object.prototype.hasOwnProperty.call(
      TONE_INSTRUCTIONS,
      rawTone,
    )
      ? rawTone
      : "professional";

    if (cleanContent.length < 10) {
      return res.status(400).json({
        msg: "Note content is too short to polish (minimum 10 characters).",
      });
    }

    const prompt = `You are a careful editor for a note-taking app called NoteNex.
Fix grammar, spelling, punctuation, and sentence flow in the following note.
Keep the EXACT same language as the original note (Sinhala or English—do not translate).
Preserve all original facts, names, dates, numbers, and core meaning.
Rewrite using plain text formatting (line breaks and simple "-" bullets if helpful). Do not use Markdown bold (**) or headings (#).

Requested tone (${selectedTone}):
${TONE_INSTRUCTIONS[selectedTone]}

Also return 2 to 4 very short bullet points describing the main improvements you made (in the same language as the note).

Original note:
${cleanContent}`;

    const parsed = await generateStructuredJson(prompt, {
      type: Type.OBJECT,
      properties: {
        polishedContent: { type: Type.STRING },
        changes: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: ["polishedContent", "changes"],
    });

    const polishedContent =
      typeof parsed.polishedContent === "string" &&
      parsed.polishedContent.trim()
        ? parsed.polishedContent.trim()
        : cleanContent;

    const changes = Array.isArray(parsed.changes)
      ? parsed.changes.filter((item) => typeof item === "string" && item.trim())
      : [];

    return res.json({ polishedContent, changes });
  } catch (error) {
    console.error("AI Polish Error:", error);
    return res.status(500).json({
      msg: "Failed to polish note. Please try again.",
    });
  }
});


module.exports = router;
