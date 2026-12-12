
module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    const supabaseUrl = process.env.SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!apiKey || !supabaseUrl || !serviceKey) {
      return res.status(500).json({
        error: "Server configuration missing."
      });
    }

    // 1. Vérifier le token de connexion
    const authHeader = req.headers.authorization || "";
    const accessToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7)
      : "";

    if (!accessToken) {
      return res.status(401).json({
        error: "Please log in to continue."
      });
    }

    const authResponse = await fetch(
      `${supabaseUrl}/auth/v1/user`,
      {
        headers: {
          "apikey": serviceKey,
          "Authorization": `Bearer ${accessToken}`
        }
      }
    );

    if (!authResponse.ok) {
      return res.status(401).json({
        error: "Your session is invalid. Please log in again."
      });
    }

    const user = await authResponse.json();

    if (!user || !user.id) {
      return res.status(401).json({
        error: "Unable to verify your account."
      });
    }

    // 2. Vérifier les données reçues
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

    // 3. Consommer le quota côté serveur
    const quotaResponse = await fetch(
      `${supabaseUrl}/rest/v1/rpc/consume_studyai_generation`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": serviceKey,
          "Authorization": `Bearer ${serviceKey}`
        },
        body: JSON.stringify({
          p_user_id: user.id
        })
      }
    );

    if (!quotaResponse.ok) {
      const quotaError = await quotaResponse.text();
      console.error("Quota error:", quotaError);

      return res.status(500).json({
        error: "Unable to verify your generation limit."
      });
    }

    const quota = await quotaResponse.json();

    if (!quota.allowed) {
      return res.status(429).json({
        error: quota.plan === "premium"
          ? "You have reached your monthly limit of 100 generations."
          : "You have reached your daily limit of 2 generations.",
        plan: quota.plan,
        remaining: 0
      });
    }

    // 4. Génération avec Gemini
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

    // 5. Renvoyer le résultat et le quota restant
    return res.status(200).json({
      result,
      plan: quota.plan,
      remaining: quota.remaining
    });

  } catch (error) {
    console.error("StudyAI server error:", error);

    return res.status(500).json({
      error: "An unexpected server error occurred."
    });
  }
};
