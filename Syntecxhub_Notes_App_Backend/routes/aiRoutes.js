const router = require("express").Router();
const { GoogleGenAI } = require("@google/genai");
const authMiddleware = require("../middleware/authMiddleware");

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

router.post("/generate-note",authMiddleware, async (req, res) => {
  try {
    const { prompt } = req.body;

    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ msg: "Prompt is required" });
    }

    const systemPrompt = `You are a helpful note-taking assistant for an app called NoteNex.
Generate a well-structured, concise, and useful note based on the user's prompt.
Reply in the same language as the user's prompt (Sinhala or English).
Return ONLY a valid JSON object with exactly two keys: "title" (short, clear title) and "content" (well-formatted note body using plain text and bullet points if helpful).`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: `${systemPrompt}\n\nUser Prompt: ${prompt}`,
      config: {
        responseMimeType: "application/json",
      },
    });

    const generatedNote = JSON.parse(response.text);

    res.json({
      title: generatedNote.title || "AI Generated Note",
      content: generatedNote.content || "",
    });
  } catch (error) {
    console.error("Gemini Generate Note Error:", error);
    res.status(500).json({ msg: "Failed to generate note with AI" });
  }
});

module.exports = router;