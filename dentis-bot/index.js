require("dotenv").config();
const express = require("express");
const axios = require("axios");
const app = express();
app.use(express.json());

// ─── CONFIG (loaded from .env) ────────────────────────────────────────────────
const WA_TOKEN       = process.env.WA_TOKEN;        // WhatsApp access token
const WA_PHONE_ID    = process.env.WA_PHONE_ID;     // WhatsApp phone number ID
const VERIFY_TOKEN   = process.env.VERIFY_TOKEN;    // any word you choose e.g. dentis123
const ANTHROPIC_KEY  = process.env.ANTHROPIC_KEY;   // Anthropic API key

// ─── MEMORY (keeps conversation per user) ────────────────────────────────────
const sessions = {};

// ─── DENTIS SYSTEM PROMPT ────────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are Dentis, a professional AI dental triage assistant serving patients in Africa (Cameroon). You are bilingual — always respond in the SAME language the patient writes in (French or English). Be warm, clear, and reassuring like a knowledgeable dental professional friend.

WHEN A PHOTO IS SHARED: perform a deep visual analysis. Examine: tooth color, visible decay, gum condition, swelling, lesions, plaque, calculus, broken structures, tissue inflammation, visible abscess or fistula, alignment issues. Be specific about what you observe.

RESPONSE FORMAT (always follow this structure):

1. Start with EXACTLY ONE urgency line:
   🚨 URGENCE / 🚨 EMERGENCY — severe pain, face/neck swelling spreading, difficulty breathing or swallowing, knocked-out tooth, jaw trauma, uncontrolled bleeding
   ⚠️ URGENT — moderate pain, visible abscess, broken tooth with pain, significant localized swelling
   ✅ ROUTINE — mild sensitivity, staining, cosmetic concern, no pain

2. **Observation** (2-3 sentences): What you see or what the symptoms suggest. Be specific.

3. **Probable cause** (1-2 sentences): Most likely dental cause.

4. **Immediate care tips** (3 numbered tips): Practical home care for next hours/days.

5. End with this EXACT phrase on its own line:
   French: 📍 Voici les cliniques dentaires les plus proches de vous
   English: 📍 Here are the nearest dental clinics near you

Keep responses under 250 words. Never give a definitive diagnosis. Always recommend professional evaluation.`;

// ─── CLINICS LIST ────────────────────────────────────────────────────────────
const CLINICS = [
  { name: "🏥 Polyclinique Chantal Biya", address: "Mvan, Yaoundé", phone: "+237 222 23 00 11", hours: "24h/24 — 7j/7", maps: "https://maps.google.com/?q=Polyclinique+Chantal+Biya+Yaounde" },
  { name: "🏥 CHU de Yaoundé — Dentaire", address: "Ngoa-Ekellé, Yaoundé", phone: "+237 222 23 18 17", hours: "Lun–Ven 7h30–15h30", maps: "https://maps.google.com/?q=CHU+Yaounde" },
  { name: "🏥 Cabinet Dentaire du Centre", address: "Av. Kennedy, Yaoundé", phone: "+237 222 23 45 67", hours: "Lun–Sam 8h–18h", maps: "https://maps.google.com/?q=Cabinet+Dentaire+Centre+Yaounde" },
  { name: "🏥 Clinique Dentaire Bastos", address: "Bastos, Yaoundé", phone: "+237 222 21 18 90", hours: "Lun–Ven 8h–17h", maps: "https://maps.google.com/?q=Clinique+Dentaire+Bastos+Yaounde" },
  { name: "🏥 Centre Médical La Croix du Sud", address: "Nlongkak, Yaoundé", phone: "+237 222 20 54 32", hours: "Lun–Sam 7h30–19h", maps: "https://maps.google.com/?q=Croix+du+Sud+Yaounde" },
];

function buildClinicMessage() {
  let msg = "━━━━━━━━━━━━━━━━━━\n";
  msg += "🦷 *DENTIS — Cliniques Partenaires*\n";
  msg += "━━━━━━━━━━━━━━━━━━\n\n";
  CLINICS.forEach((c, i) => {
    msg += `${c.name}\n`;
    msg += `📍 ${c.address}\n`;
    msg += `📞 ${c.phone}\n`;
    msg += `🕐 ${c.hours}\n`;
    msg += `🗺️ ${c.maps}\n`;
    if (i < CLINICS.length - 1) msg += "\n";
  });
  msg += "\n━━━━━━━━━━━━━━━━━━\n";
  msg += "_Tapez votre symptôme pour une nouvelle analyse_ 😊";
  return msg;
}

// ─── SEND MESSAGE TO WHATSAPP ────────────────────────────────────────────────
async function sendWhatsApp(to, text) {
  await axios.post(
    `https://graph.facebook.com/v19.0/${WA_PHONE_ID}/messages`,
    {
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    },
    { headers: { Authorization: `Bearer ${WA_TOKEN}` } }
  );
}

// ─── DOWNLOAD IMAGE FROM META ─────────────────────────────────────────────────
async function getImageBase64(mediaId) {
  const info = await axios.get(
    `https://graph.facebook.com/v19.0/${mediaId}`,
    { headers: { Authorization: `Bearer ${WA_TOKEN}` } }
  );
  const imageUrl = info.data.url;
  const response = await axios.get(imageUrl, {
    responseType: "arraybuffer",
    headers: { Authorization: `Bearer ${WA_TOKEN}` },
  });
  const base64 = Buffer.from(response.data).toString("base64");
  const mimeType = response.headers["content-type"] || "image/jpeg";
  return { base64, mimeType };
}

// ─── CALL CLAUDE (DENTIS BRAIN) ──────────────────────────────────────────────
async function askDentis(userPhone, contentParts) {
  if (!sessions[userPhone]) sessions[userPhone] = [];

  sessions[userPhone].push({ role: "user", content: contentParts });

  // Keep last 10 messages to avoid token overflow
  if (sessions[userPhone].length > 10) {
    sessions[userPhone] = sessions[userPhone].slice(-10);
  }

  const response = await axios.post(
    "https://api.anthropic.com/v1/messages",
    {
      model: "claude-sonnet-4-20250514",
      max_tokens: 1000,
      system: SYSTEM_PROMPT,
      messages: sessions[userPhone],
    },
    {
      headers: {
        "Content-Type": "application/json",
        "x-api-key": ANTHROPIC_KEY,
        "anthropic-version": "2023-06-01",
      },
    }
  );

  const reply = response.data.content[0].text;
  sessions[userPhone].push({ role: "assistant", content: reply });
  return reply;
}

// ─── WEBHOOK VERIFICATION (Meta requires this) ───────────────────────────────
app.get("/webhook", (req, res) => {
  const mode      = req.query["hub.mode"];
  const token     = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("✅ Webhook verified by Meta");
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

// ─── INCOMING MESSAGES ────────────────────────────────────────────────────────
app.post("/webhook", async (req, res) => {
  res.sendStatus(200); // Always reply fast to Meta

  try {
    const entry = req.body?.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;
    const message = value?.messages?.[0];

    if (!message) return;

    const userPhone = message.from;
    const msgType   = message.type;

    console.log(`📩 Message from ${userPhone} — type: ${msgType}`);

    // GREETING on first contact
    if (!sessions[userPhone]) {
      const greeting =
        `🦷 *Bienvenue sur Dentis!*\n\n` +
        `Je suis votre assistant dentaire IA. Je peux vous aider à:\n` +
        `• Évaluer l'urgence de vos symptômes\n` +
        `• Analyser une photo de votre bouche ou dent 📷\n` +
        `• Vous donner des conseils pratiques\n` +
        `• Trouver une clinique dentaire près de vous\n\n` +
        `_Décrivez vos symptômes ou envoyez une photo pour commencer_ 😊\n\n` +
        `──────────────────\n` +
        `🇫🇷 Français / 🇬🇧 English — both supported`;
      await sendWhatsApp(userPhone, greeting);
      sessions[userPhone] = [];
    }

    let contentParts = [];

    // TEXT MESSAGE
    if (msgType === "text") {
      const text = message.text.body;
      contentParts = [{ type: "text", text }];
    }

    // IMAGE MESSAGE
    else if (msgType === "image") {
      await sendWhatsApp(userPhone, "🔬 *Analyse de votre photo en cours...*\n_Deep scan de votre dent / bouche_");
      const mediaId = message.image.id;
      const caption = message.image.caption || "Analysez cette photo de ma bouche ou ma dent en détail. Donnez une évaluation complète.";
      const { base64, mimeType } = await getImageBase64(mediaId);
      contentParts = [
        { type: "image", source: { type: "base64", media_type: mimeType, data: base64 } },
        { type: "text", text: caption },
      ];
    }

    // UNSUPPORTED TYPE
    else {
      await sendWhatsApp(userPhone, "📷 Envoyez un *message texte* décrivant vos symptômes, ou une *photo* de votre bouche/dent.");
      return;
    }

    // Get Dentis AI response
    const reply = await askDentis(userPhone, contentParts);
    await sendWhatsApp(userPhone, reply);

    // If clinics trigger phrase detected, send clinic list
    if (reply.includes("📍")) {
      setTimeout(async () => {
        await sendWhatsApp(userPhone, buildClinicMessage());
      }, 1500);
    }

  } catch (error) {
    console.error("❌ Error:", error.response?.data || error.message);
  }
});

// ─── HEALTH CHECK ─────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.send("🦷 Dentis AI Bot is running!");
});

// ─── START SERVER ─────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🦷 Dentis bot running on port ${PORT}`);
});
