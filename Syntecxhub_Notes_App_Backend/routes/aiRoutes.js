const router = require("express").Router();
const { GoogleGenAI, Type } = require("@google/genai");
const authMiddleware = require("../middleware/authMiddleware");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const multer = require("multer");

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const GEMINI_MODEL = process.env.GEMINI_MODEL;


const UPLOAD_DIR = path.join(__dirname, "..", "uploads");
const DATA_DIR = path.join(__dirname, "..", "data");
const INDEX_FILE = path.join(DATA_DIR, "resources.json");

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const readResourceIndex = () => {
  try {
    if (!fs.existsSync(INDEX_FILE)) return {};
    return JSON.parse(fs.readFileSync(INDEX_FILE, "utf8") || "{}");
  } catch {
    return {};
  }
};

const writeResourceIndex = (data) => {
  fs.writeFileSync(INDEX_FILE, JSON.stringify(data, null, 2), "utf8");
};

const getUserId = (req) =>
  String(req.user?.id || req.user?._id || req.user?.userId || req.userId || "");

const ALLOWED_EXTENSIONS = new Set([
  ".pdf",
  ".txt",
  ".md",
  ".csv",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
]);

const resolveMimeType = (file) => {
  const ext = path.extname(file.originalname || "").toLowerCase();
  const map = {
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
  };
  return map[ext] || file.mimetype || "application/octet-stream";
};

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : "";
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: { files: 5, fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const mime = (file.mimetype || "").toLowerCase();
    const allowedMime =
      mime === "application/pdf" ||
      mime.startsWith("image/") ||
      mime.startsWith("text/");

    if (ALLOWED_EXTENSIONS.has(ext) || allowedMime) {
      cb(null, true);
    } else {
      cb(
        new Error(
          `Unsupported file type (${file.originalname}). Please upload PDF, Image, TXT, MD, or CSV files.`,
        ),
      );
    }
  },
});

async function waitForGeminiFileActive(fileName, maxAttempts = 20) {
  let info = await ai.files.get({ name: fileName });
  let attempts = 0;

  while (info.state === "PROCESSING" && attempts < maxAttempts) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    info = await ai.files.get({ name: fileName });
    attempts += 1;
  }

  if (info.state !== "ACTIVE") {
    throw new Error(`File processing failed or timed out (state: ${info.state})`);
  }
  return info;
}

const isGeminiFileFresh = (record) => {
  const FORTY_HOURS_MS = 40 * 60 * 60 * 1000;
  return Boolean(
    record?.geminiFileUri &&
      record?.uploadedAt &&
      Date.now() - record.uploadedAt < FORTY_HOURS_MS,
  );
};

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


router.post("/resources/upload", (req, res) => {
  upload.array("files", 5)(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ msg: err.message || "File upload failed." });
    }

    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ msg: "Please select at least one file." });
    }

    const userId = getUserId(req);
    const index = readResourceIndex();
    const uploadedResults = [];

    try {
      for (const file of files) {
        const mimeType = resolveMimeType(file);
        const originalName = file.originalname || file.filename;

        const geminiUpload = await ai.files.upload({
          file: file.path,
          config: {
            mimeType,
            displayName: originalName,
          },
        });

        const activeFile = await waitForGeminiFileActive(geminiUpload.name);

        const id = crypto.randomUUID();
        const record = {
          id,
          userId,
          originalName,
          mimeType,
          size: file.size || 0,
          geminiFileName: activeFile.name,
          geminiFileUri: activeFile.uri,
          uploadedAt: Date.now(),
        };

        index[id] = record;
        uploadedResults.push({
          id: record.id,
          originalName: record.originalName,
          mimeType: record.mimeType,
          size: record.size,
        });
      }

      writeResourceIndex(index);

      return res.json({
        resources: uploadedResults,
        message: `I have read ${uploadedResults.length} resource file(s). What would you like to know or extract from them?`,
      });
    } catch (error) {
      console.error("AI Resource Upload Error:", error);
      return res.status(500).json({
        msg: "Failed to read uploaded files with AI. Please try again.",
      });
    } finally {
      for (const file of files) {
        try {
          if (file.path && fs.existsSync(file.path)) {
            fs.unlinkSync(file.path);
          }
        } catch {}
      }
    }
  });
});

// Route 4B: Ask questions from the Gemini-uploaded resources
router.post("/resources/ask", async (req, res) => {
  try {
    const resourceIds = Array.isArray(req.body?.resourceIds)
      ? req.body.resourceIds
      : [];
    const question =
      typeof req.body?.question === "string" ? req.body.question.trim() : "";
    const history = Array.isArray(req.body?.history)
      ? req.body.history.slice(-6)
      : [];

    if (resourceIds.length === 0) {
      return res.status(400).json({ msg: "No resources selected." });
    }
    if (!question) {
      return res.status(400).json({ msg: "Please enter a question or request." });
    }

    const userId = getUserId(req);
    const index = readResourceIndex();
    const parts = [];
    const matchedFiles = [];

    for (const id of resourceIds) {
      const record = index[id];
      if (!record || (record.userId && userId && record.userId !== userId)) {
        continue;
      }

      if (!isGeminiFileFresh(record)) {
        return res.status(410).json({
          msg: "Your uploaded resource session has expired. Please upload the file(s) again.",
        });
      }

      matchedFiles.push(record);
      parts.push({ text: `--- Resource File: ${record.originalName} ---` });
      parts.push({
        fileData: {
          fileUri: record.geminiFileUri,
          mimeType: record.mimeType,
        },
      });
    }

    if (matchedFiles.length === 0) {
      return res.status(404).json({
        msg: "Uploaded resources could not be found. Please upload them again.",
      });
    }

    const historyBlock =
      history.length > 0
        ? history
            .map(
              (m) =>
                `${m.role === "user" ? "User" : "Assistant"}: ${String(m.text || "").slice(0, 800)}`,
            )
            .join("\n")
        : "None";

    const fileListText = matchedFiles.map((f) => f.originalName).join(", ");

    const instruction = `You are a strictly grounded document assistant for the NoteNex app.
Read ALL attached resource file(s) carefully: ${fileListText}.

Rules:
1. Answer using ONLY facts, tasks, activities, exercises, deadlines, and details explicitly present inside the attached file(s).
2. Do NOT invent, assume, or add items not present in the files. If requested information is missing or unreadable, clearly state that it was not found in the uploaded resource(s).
3. Include every relevant item completely—do not skip items when asked for a full list of tasks, activities, or exercises.
4. Reply in the same language as the user's question (Sinhala or English). Keep exact names, codes, dates, and technical terms from the file.
5. Format "answer" cleanly in plain text (no Markdown ** bold or # headings). When listing tasks, activities, or to-dos, use "- [ ] " checklist lines and mention which file/section they came from when multiple files are attached.
6. Set "noteTitle" to a concise, descriptive title combining the relevant resource name(s) and what the user asked for (e.g., "Chapter 1.pdf — Activities & Tasks").
7. Set "referencedFiles" to the exact file names from [${fileListText}] that support your answer.

Recent conversation:
${historyBlock}

User request:
${question}`;

    parts.push({ text: instruction });

    const parsed = await generateStructuredJson(
      [{ role: "user", parts }],
      {
        type: Type.OBJECT,
        properties: {
          noteTitle: { type: Type.STRING },
          answer: { type: Type.STRING },
          referencedFiles: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ["noteTitle", "answer", "referencedFiles"],
      },
      { temperature: 0.1 },
    );

    return res.json({
      noteTitle:
        typeof parsed.noteTitle === "string" && parsed.noteTitle.trim()
          ? parsed.noteTitle.trim()
          : `${matchedFiles[0].originalName} — Notes`,
      answer: typeof parsed.answer === "string" ? parsed.answer.trim() : "",
      referencedFiles: Array.isArray(parsed.referencedFiles)
        ? parsed.referencedFiles.filter((f) => typeof f === "string")
        : [matchedFiles[0].originalName],
    });
  } catch (error) {
    console.error("AI Resource Ask Error:", error);
    return res.status(500).json({
      msg: "Failed to analyze resources. Please try again.",
    });
  }
});



module.exports = router;
