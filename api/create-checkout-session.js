
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Méthode non autorisée."
    });
  }

  try {
    // Vérification des variables d'environnement
    const {
      STRIPE_SECRET_KEY,
      STRIPE_PRICE_ID,
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY
    } = process.env;

    if (
      !STRIPE_SECRET_KEY ||
      !STRIPE_PRICE_ID ||
      !SUPABASE_URL ||
      !SUPABASE_SERVICE_ROLE_KEY
    ) {
      return res.status(500).json({
        error: "Configuration serveur incomplète."
      });
    }

    // Vérification du token Supabase
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Authentification requise."
      });
    }

    const accessToken = authHeader.slice(7);

    const userResponse = await fetch(
      `${SUPABASE_URL}/auth/v1/user`,
      {
        method: "GET",
        headers: {
          "apikey": SUPABASE_SERVICE_ROLE_KEY,
          "Authorization": `Bearer ${accessToken}`
        }
      }
    );

    if (!userResponse.ok) {
      return res.status(401).json({
        error: "Session utilisateur invalide."
      });
    }

    const user = await userResponse.json();

    if (!user.id || !user.email) {
      return res.status(401).json({
        error: "Utilisateur invalide."
      });
    }

    // Création de la session Stripe Checkout
    const params = new URLSearchParams();

    params.append("mode", "subscription");
    params.append("line_items[0][price]", STRIPE_PRICE_ID);
    params.append("line_items[0][quantity]", "1");

    params.append(
      "success_url",
      "https://studyai-lac-sigma.vercel.app/?payment=success"
    );

    params.append(
      "cancel_url",
      "https://studyai-lac-sigma.vercel.app/?payment=cancelled"
    );

    params.append("client_reference_id", user.id);
    params.append("customer_email", user.email);

    params.append("metadata[supabase_user_id]", user.id);

    params.append(
      "subscription_data[metadata][supabase_user_id]",
      user.id
    );

    // Appel de l'API Stripe
    const stripeResponse = await fetch(
      "https://api.stripe.com/v1/checkout/sessions",
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${STRIPE_SECRET_KEY}`,
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: params
      }
    );

    const session = await stripeResponse.json();

    if (!stripeResponse.ok) {
      console.error("Erreur Stripe :", session);

      return res.status(400).json({
        error: "Impossible de créer la session de paiement."
      });
    }

    return res.status(200).json({
      url: session.url
    });

  } catch (error) {
    console.error("Erreur Checkout :", error);

    return res.status(500).json({
      error: "Une erreur serveur est survenue."
    });
  }
}
