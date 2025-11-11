import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import Stripe from "stripe";
import { createClient } from "@supabase/supabase-js";
import getRawBody from "raw-body";
import { v4 as uuidv4 } from "uuid";

dotenv.config();
const app = express();
const port = process.env.PORT || 3001;

// 🪙 Inicializar Stripe y Supabase
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// ⚠️ Necesario para que funcione el webhook correctamente
app.use((req, res, next) => {
  if (req.originalUrl === "/webhook") {
    next();
  } else {
    express.json()(req, res, next);
  }
});
app.use(cors());

/**
 * ✅ 1. Crear sesión de pago
 */
app.post("/create-checkout-session", async (req, res) => {
  try {
    const { reservaId } = req.body;
    console.log("📩 ID recibido del frontend:", reservaId);

    // Buscar la reserva
    const { data: reserva, error } = await supabase
      .from("reservas")
      .select("id, precio_total, usuario_id, evento_id")
      .eq("id", reservaId)
      .single();

    if (error || !reserva) {
      console.error("❌ Reserva no encontrada:", error);
      return res.status(404).json({ error: "Reserva no encontrada" });
    }

    console.log("✅ Reserva encontrada:", reserva);

    // Crear sesión de pago
    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency: "mxn",
            unit_amount: Math.round(reserva.precio_total * 100),
            product_data: {
              name: "Pago de boletos - FestivalApp",
              description: `Reserva #${reserva.id}`,
            },
          },
          quantity: 1,
        },
      ],
      success_url: `http://${req.hostname}:${port}/payment-success`,
      cancel_url: `http://${req.hostname}:${port}/payment-cancel`,
      metadata: {
        reserva_id: reserva.id,
      },
    });

    console.log("✅ Sesión de pago creada:", session.url);
    return res.json({ url: session.url });
  } catch (err) {
    console.error("❌ Error al crear sesión:", err);
    return res.status(500).json({ error: "No se pudo crear la sesión de pago" });
  }
});

/**
 * ✅ 2. Webhook de Stripe → marcar reserva como pagada
 */
app.post("/webhook", async (req, res) => {
  let event;

  try {
    const rawBody = await getRawBody(req);
    const sig = req.headers["stripe-signature"];
    event = stripe.webhooks.constructEvent(
      rawBody,
      sig,
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("❌ Error al validar webhook:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const reservaId = session.metadata.reserva_id;

    console.log("✅ Pago completado para reserva:", reservaId);

    // Generar un QR único
    const qrToken = uuidv4();

    // Actualizar el estado de la reserva
    const { error } = await supabase
      .from("reservas")
      .update({
        estado: "pagado",
        qr_code: qrToken,
        qr_usado: false,
      })
      .eq("id", reservaId);

    if (error) {
      console.error("❌ Error al actualizar la reserva:", error);
    } else {
      console.log(`✅ Reserva ${reservaId} marcada como PAGADA ✅`);
    }
  }

  res.json({ received: true });
});

/**
 * ✅ 3. Rutas de redirección tras el pago
 */
app.get("/payment-success", (req, res) => {
  res.send(`
    <html>
      <head>
        <meta http-equiv="refresh" content="0; url=exp://192.168.1.135:8081/--/MyTickets" />
      </head>
      <body style="font-family: sans-serif; text-align: center; padding-top: 50px;">
        <h2>✅ Pago completado correctamente</h2>
        <p>Volviendo a la app...</p>
      </body>
    </html>
  `);
});

app.get("/payment-cancel", (req, res) => {
  res.send(`
    <html>
      <head>
        <meta http-equiv="refresh" content="0; url=exp://192.168.1.135:8081/--/Home" />
      </head>
      <body style="font-family: sans-serif; text-align: center; padding-top: 50px;">
        <h2>❌ Pago cancelado</h2>
        <p>Volviendo a la app...</p>
      </body>
    </html>
  `);
});

/**
 * ✅ 4. Ruta QR de un solo uso
 * - Si el token existe y no se ha usado → marcar como usado y redirigir a boleto válido.
 * - Si ya fue usado o no existe → redirigir a boleto inválido.
 */
app.get("/qr-verify/:token", async (req, res) => {
  const { token } = req.params;

  const { data: reserva, error } = await supabase
    .from("reservas")
    .select("id, qr_usado")
    .eq("qr_code", token)
    .single();

  if (error || !reserva) {
    return res.redirect("https://sites.google.com/view/boleto-no-verificado/p%C3%A1gina-principal");
  }

  if (reserva.qr_usado) {
    return res.redirect("https://sites.google.com/view/boleto-no-verificado/p%C3%A1gina-principal");
  }

  // ✅ Si no ha sido usado → lo marcamos como usado y redirigimos a boleto válido
  await supabase.from("reservas").update({ qr_usado: true }).eq("id", reserva.id);
  return res.redirect("https://sites.google.com/view/boletoverificado/p%C3%A1gina-principal");
});

// 🟢 Servidor en marcha
app.listen(port, () => {
  console.log(`🚀 Servidor funcionando en http://localhost:${port}`);
});
