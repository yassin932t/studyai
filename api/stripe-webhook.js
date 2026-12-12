
import crypto from "crypto";

export const config = {
  api: {
    bodyParser: false
  }
};

async function getRawBody(req) {
  const chunks = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function verifyStripeSignature(rawBody, signature, secret) {
  if (!signature) return false;

  const parts = signature.split(",");
  const timestamp = parts.find(p => p.startsWith("t="))?.slice(2);
  const signatures = parts
    .filter(p => p.startsWith("v1="))
    .map(p => p.slice(3));

  if (!timestamp || signatures.length === 0) return false;

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));

  if (!Number.isFinite(age) || age > 300) return false;

  const signedPayload = `${timestamp}.${rawBody}`;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(signedPayload)
    .digest("hex");

  return signatures.some(signature => {
    const a = Buffer.from(signature, "hex");
    const b = Buffer.from(expected, "hex");

    return a.length === b.length &&
      crypto.timingSafeEqual(a, b);
  });
}

async function getStripeSubscription(subscriptionId, secret) {
  const response = await fetch(
    `https://api.stripe.com/v1/subscriptions/${subscriptionId}`,
    {
      headers: {
        Authorization: `Bearer ${secret}`
      }
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error("Impossible de récupérer l'abonnement Stripe.");
  }

  return data;
}

async function updateSupabaseAccount(userId, plan) {
  const {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY
  } = process.env;

  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
    Prefer: "return=representation"
  };

  const accountUrl =
    `${SUPABASE_URL}/rest/v1/studyai_accounts?user_id=eq.${encodeURIComponent(userId)}`;

  // Mettre à jour le compte existant
  const updateResponse = await fetch(accountUrl, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ plan })
  });

  if (!updateResponse.ok) {
    throw new Error("Erreur lors de la mise à jour du compte Supabase.");
  }

  const updatedAccounts = await updateResponse.json();

  // Créer le compte s'il n'existe pas encore
  if (updatedAccounts.length === 0) {
    const today = new Date().toISOString().slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;

    const insertResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/studyai_accounts?on_conflict=user_id`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          user_id: userId,
          plan,
          daily_count: 0,
          daily_date: today,
          monthly_count: 0,
          monthly_period: monthStart
        })
      }
    );

    if (!insertResponse.ok) {
      throw new Error("Impossible de créer le compte Supabase.");
    }
  }
}

async function syncSubscription(subscription, secret) {
  const userId = subscription.metadata?.supabase_user_id;

  if (!userId) {
    throw new Error("Identifiant utilisateur absent des métadonnées Stripe.");
  }

  const premiumStatuses = ["active", "trialing", "past_due"];

  const plan = premiumStatuses.includes(subscription.status)
    ? "premium"
    : "free";

  await updateSupabaseAccount(userId, plan);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Méthode non autorisée."
    });
  }

  const {
    STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET,
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY
  } = process.env;

  if (
    !STRIPE_SECRET_KEY ||
    !STRIPE_WEBHOOK_SECRET ||
    !SUPABASE_URL ||
    !SUPABASE_SERVICE_ROLE_KEY
  ) {
    return res.status(500).json({
      error: "Configuration serveur incomplète."
    });
  }

  try {
    const rawBody = await getRawBody(req);

    const signature = req.headers["stripe-signature"];

    const isValid = verifyStripeSignature(
      rawBody,
      signature,
      STRIPE_WEBHOOK_SECRET
    );

    if (!isValid) {
      return res.status(400).json({
        error: "Signature Stripe invalide."
      });
    }

    const event = JSON.parse(rawBody.toString("utf8"));

    // Paiement initial terminé
    if (event.type === "checkout.session.completed") {
      const session = event.data.object;

      if (session.mode === "subscription" && session.subscription) {
        const subscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription.id;

        const subscription = await getStripeSubscription(
          subscriptionId,
          STRIPE_SECRET_KEY
        );

        if (
          !subscription.metadata?.supabase_user_id &&
          session.metadata?.supabase_user_id
        ) {
          subscription.metadata = {
            ...subscription.metadata,
            supabase_user_id: session.metadata.supabase_user_id
          };
        }

        await syncSubscription(subscription, STRIPE_SECRET_KEY);
      }
    }

    // Modification ou suppression d'un abonnement
    if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await syncSubscription(
        event.data.object,
        STRIPE_SECRET_KEY
      );
    }

    // Mise à jour après paiement ou échec d'une facture
    if (
      event.type === "invoice.paid" ||
      event.type === "invoice.payment_failed"
    ) {
      const invoice = event.data.object;

      const subscriptionId =
        invoice.subscription ||
        invoice.parent?.subscription_details?.subscription;

      if (subscriptionId) {
        const subscription = await getStripeSubscription(
          typeof subscriptionId === "string"
            ? subscriptionId
            : subscriptionId.id,
          STRIPE_SECRET_KEY
        );

        await syncSubscription(subscription, STRIPE_SECRET_KEY);
      }
    }

    return res.status(200).json({
      received: true
    });

  } catch (error) {
    console.error("Erreur webhook Stripe :", error);

    return res.status(500).json({
      error: "Erreur lors du traitement du webhook."
    });
  }
}
