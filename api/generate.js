
module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        error: "AI configuration missing"
      });
    }

    const { text, task } = req.body || {};

    if (!text || typeof text !== "string") {
      return res.status(400).json({
        error: "Please provide course text."
      });
    }

    if (text.length > 40000) {
      return res.status(413).json({
        error: "Document too long. Please use a shorter course."
      });
    }

    const instructions = {
      summary: "Create a clear, structured study summary with headings and key definitions.",
      flashcards: "Create 10 useful question-and-answer flashcards.",
      quiz: "Create 10 multiple-choice questions with four options each. Give the correct answer and a short explanation."
    };

    const instruction = instructions[task];

    if (!instruction) {
      return res.status(400).json({
        error: "Unknown study task."
      });
    }

    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `${instruction}\n\nUse only the information in this course. If information is missing, say so.\n\nCOURSE:\n${text}`
            }]
          }]
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      console.error("Gemini API error:", data.error?.message);
      return res.status(502).json({
        error: "The AI service could not process your request."
      });
    }

    const result = data.candidates?.[0]?.content?.parts
      ?.map(part => part.text || "")
      .join("\n");

    if (!result) {
      return res.status(502).json({
        error: "The AI returned an empty response."
      });
    }

    return res.status(200).json({
      result
    });

  } catch (error) {
    console.error("StudyAI server error:", error);
    return res.status(500).json({
      error: "An unexpected server error occurred."
    });
  }
};
