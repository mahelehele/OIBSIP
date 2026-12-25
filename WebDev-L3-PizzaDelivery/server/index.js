import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import cron from "node-cron";
import nodemailer from "nodemailer";
import mongoose from "mongoose";
import crypto from "crypto";
import Razorpay from "razorpay";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || "oibsip-development-secret";
const users = [];
const menu = [
  { id: "margherita", name: "The Margherita", description: "San Marzano tomato, fior di latte, fresh basil.", price: 18 },
  { id: "hot-honey", name: "Hot Honey", description: "Pepperoni, smoked mozzarella, chilli honey.", price: 22 },
  { id: "garden", name: "Garden Patch", description: "Roasted peppers, mushroom, olives, pesto.", price: 20 },
];
let inventory = [
  { id: "base-classic", category: "Bases", name: "Classic Hand Tossed", quantity: 48 },
  { id: "base-thin", category: "Bases", name: "Thin Crust", quantity: 18 },
  { id: "sauce-tomato", category: "Sauces", name: "Tomato Basil", quantity: 42 },
  { id: "cheese-mozz", category: "Cheeses", name: "Mozzarella", quantity: 16 },
  { id: "veg-pepper", category: "Vegetables", name: "Bell Peppers", quantity: 12 },
  { id: "veg-mushroom", category: "Vegetables", name: "Mushrooms", quantity: 9 },
];
let orders = [];

const userSchema = new mongoose.Schema({
  externalId: { type: String, unique: true },
  name: String,
  email: { type: String, unique: true },
  passwordHash: String,
  isAdmin: { type: Boolean, default: false },
  isVerified: { type: Boolean, default: false },
});
const orderSchema = new mongoose.Schema({
  externalId: { type: String, unique: true },
  userId: String,
  customerName: String,
  custom: mongoose.Schema.Types.Mixed,
  items: mongoose.Schema.Types.Mixed,
  delivery: mongoose.Schema.Types.Mixed,
  total: Number,
  status: String,
  createdAt: { type: Date, default: Date.now },
});
const inventorySchema = new mongoose.Schema({
  externalId: { type: String, unique: true },
  category: String,
  name: String,
  quantity: Number,
});
const MongoUser = mongoose.models.MongoUser || mongoose.model("MongoUser", userSchema);
const MongoOrder = mongoose.models.MongoOrder || mongoose.model("MongoOrder", orderSchema);
const MongoInventory = mongoose.models.MongoInventory || mongoose.model("MongoInventory", inventorySchema);
const verificationTokens = new Map();
const resetTokens = new Map();
const LOW_STOCK_THRESHOLD = Number(process.env.LOW_STOCK_THRESHOLD || 20);
let razorpay = null;
if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
  razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}

if (process.env.MONGODB_URI) {
  mongoose.connect(process.env.MONGODB_URI).then(async () => {
    console.log("MongoDB connected");
    const [storedUsers, storedOrders, storedInventory] = await Promise.all([
      MongoUser.find({}),
      MongoOrder.find({}).sort({ createdAt: -1 }),
      MongoInventory.find({}),
    ]);
    if (storedUsers.length) users.splice(0, users.length, ...storedUsers.map((user) => ({ id: user.externalId, name: user.name, email: user.email, passwordHash: user.passwordHash, isAdmin: user.isAdmin, isVerified: user.isVerified })));
    else await Promise.all(users.map((user) => MongoUser.updateOne({ externalId: user.id }, { externalId: user.id, name: user.name, email: user.email, passwordHash: user.passwordHash, isAdmin: user.isAdmin, isVerified: user.isVerified }, { upsert: true })));
    if (storedOrders.length) orders.splice(0, orders.length, ...storedOrders.map((order) => ({ id: order.externalId, userId: order.userId, customerName: order.customerName, custom: order.custom, items: order.items, delivery: order.delivery, total: order.total, status: order.status, createdAt: order.createdAt })));
    if (storedInventory.length) inventory.splice(0, inventory.length, ...storedInventory.map((item) => ({ id: item.externalId, category: item.category, name: item.name, quantity: item.quantity })));
    else await MongoInventory.insertMany(inventory.map((item) => ({ externalId: item.id, category: item.category, name: item.name, quantity: item.quantity })));
  }).catch((error) => console.warn("MongoDB unavailable; using in-memory storage:", error.message));
}

users.push({
  id: "admin-1",
  name: "Kitchen Admin",
  email: "admin@forno.test",
  passwordHash: bcrypt.hashSync("admin123", 10),
  isAdmin: true,
  isVerified: true,
});

function auth(required = true) {
  return (req, res, next) => {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) {
      if (required) return res.status(401).json({ message: "Please sign in" });
      return next();
    }
    try {
      req.user = jwt.verify(header.slice(7), JWT_SECRET);
      next();
    } catch {
      res.status(401).json({ message: "Your session has expired" });
    }
  };
}

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.get("/api/menu", (_req, res) => res.json(menu));

app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = req.body;
  if (!name?.trim() || !email?.trim() || !password) return res.status(400).json({ message: "All fields are required" });
  if (password.length < 8) return res.status(400).json({ message: "Password must be at least 8 characters" });
  if (users.some((user) => user.email.toLowerCase() === email.toLowerCase())) return res.status(409).json({ message: "An account already exists with that email" });
  const user = { id: `user-${Date.now()}`, name: name.trim(), email: email.toLowerCase(), passwordHash: await bcrypt.hash(password, 10), isAdmin: false, isVerified: false };
  users.push(user);
  if (mongoose.connection.readyState === 1) await MongoUser.create({ externalId: user.id, name: user.name, email: user.email, passwordHash: user.passwordHash, isAdmin: false, isVerified: false }).catch(() => undefined);
  verificationTokens.set(user.id, crypto.randomBytes(32).toString("hex"));
  if (process.env.ADMIN_EMAIL && process.env.SMTP_HOST) {
    try {
      const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
      await transporter.sendMail({
        from: process.env.SMTP_USER,
        to: user.email,
        subject: "Verify your Forno account",
        text: `Verify this account: ${req.protocol}://${req.get("host")}/api/auth/verify/${verificationTokens.get(user.id)}`,
      });
    } catch (error) { console.warn("Verification email failed:", error.message); }
  }
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, isAdmin: false }, JWT_SECRET, { expiresIn: "7d" });
  res.status(201).json({ token, user: { id: user.id, name: user.name, email: user.email, isAdmin: false } });
});

app.post("/api/auth/verify-request", auth(false), (req, res) => {
  const email = req.body.email?.toLowerCase();
  const user = users.find((item) => item.email === email);
  if (!user) return res.status(404).json({ message: "Account not found" });
  const token = crypto.randomBytes(32).toString("hex");
  verificationTokens.set(user.id, token);
  res.json({ message: "Verification link sent", verificationUrl: `${req.protocol}://${req.get("host")}/api/auth/verify/${token}` });
});

app.get("/api/auth/verify/:token", (req, res) => {
  const entry = [...verificationTokens.entries()].find(([, token]) => token === req.params.token);
  if (!entry) return res.status(400).send("Verification link is invalid or expired.");
  const user = users.find((item) => item.id === entry[0]);
  if (user) user.isVerified = true;
  verificationTokens.delete(entry[0]);
  res.send("Email verified successfully. You can now use your Forno account.");
});

app.post("/api/auth/forgot-password", async (req, res) => {
  const email = req.body.email?.toLowerCase();
  const user = users.find((item) => item.email === email);
  if (user) {
    const token = crypto.randomBytes(32).toString("hex");
    resetTokens.set(token, { userId: user.id, expiresAt: Date.now() + 30 * 60 * 1000 });
    if (process.env.ADMIN_EMAIL && process.env.SMTP_HOST) {
      try {
        const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
        await transporter.sendMail({
          from: process.env.SMTP_USER,
          to: user.email,
          subject: "Reset your Forno password",
          text: `Reset your password using this demo token within 30 minutes: ${token}`,
        });
      } catch (error) { console.warn("Password reset email failed:", error.message); }
    }
  }
  res.json({ message: "If an account exists, password reset instructions have been sent." });
});

app.post("/api/auth/reset-password", async (req, res) => {
  const entry = resetTokens.get(req.body.token);
  if (!entry || entry.expiresAt < Date.now()) return res.status(400).json({ message: "Reset link is invalid or expired" });
  if (!req.body.password || req.body.password.length < 8) return res.status(400).json({ message: "Password must be at least 8 characters" });
  const user = users.find((item) => item.id === entry.userId);
  if (!user) return res.status(404).json({ message: "Account not found" });
  user.passwordHash = await bcrypt.hash(req.body.password, 10);
  resetTokens.delete(req.body.token);
  res.json({ message: "Password updated successfully" });
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body;
  const user = users.find((item) => item.email === email?.toLowerCase() && !item.isAdmin);
  if (!user || !(await bcrypt.compare(password || "", user.passwordHash))) return res.status(401).json({ message: "Email or password is incorrect" });
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, isAdmin: false }, JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, isAdmin: false } });
});

app.post("/api/auth/admin/login", async (req, res) => {
  const { email, password } = req.body;
  const user = users.find((item) => item.email === email?.toLowerCase() && item.isAdmin);
  if (!user || !(await bcrypt.compare(password || "", user.passwordHash))) return res.status(401).json({ message: "Email or password is incorrect" });
  const token = jwt.sign({ id: user.id, name: user.name, email: user.email, isAdmin: true }, JWT_SECRET, { expiresIn: "7d" });
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, isAdmin: true } });
});

app.get("/api/orders", auth(), (req, res) => {
  if (req.user.isAdmin) return res.json(orders);
  res.json(orders.filter((order) => order.userId === req.user.id));
});

app.get("/api/analytics", auth(), (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ message: "Admin access required" });
  const delivered = orders.filter((order) => order.status === "Sent to Delivery");
  const revenue = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  const statusCounts = ["Order Received", "In Kitchen", "Sent to Delivery"].map((status) => ({
    status,
    count: orders.filter((order) => order.status === status).length,
  }));
  res.json({
    revenue,
    orderCount: orders.length,
    deliveredCount: delivered.length,
    averageOrder: orders.length ? revenue / orders.length : 0,
    statusCounts,
    lowStockCount: inventory.filter((item) => item.quantity < LOW_STOCK_THRESHOLD).length,
  });
});

app.post("/api/payments/create", auth(), async (req, res) => {
  if (req.user.isAdmin) return res.status(403).json({ message: "Admins cannot create customer payments" });
  const amount = Math.round((Number(req.body.amount) || 2650) * 100);
  if (razorpay) {
    try {
      const payment = await razorpay.orders.create({ amount, currency: "INR", receipt: `forno_${Date.now()}` });
      return res.json({ provider: "razorpay", key: process.env.RAZORPAY_KEY_ID, order: payment });
    } catch (error) {
      return res.status(502).json({ message: "Razorpay order creation failed", detail: error.message });
    }
  }
  res.json({
    provider: "demo",
    key: "rzp_test_demo",
    order: { id: `order_demo_${Date.now()}`, amount, currency: "INR" },
  });
});

app.post("/api/payments/verify", auth(), (req, res) => {
  if (!process.env.RAZORPAY_KEY_SECRET) {
    if (req.body.success) return res.json({ verified: true, provider: "demo" });
    return res.status(400).json({ message: "Demo payment was not successful" });
  }
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  const digest = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
  if (digest !== razorpay_signature) return res.status(400).json({ message: "Payment signature verification failed" });
  res.json({ verified: true, provider: "razorpay" });
});

app.post("/api/orders", auth(), (req, res) => {
  if (req.user.isAdmin) return res.status(403).json({ message: "Admins cannot place customer orders" });
  const order = { id: `FOR-${Date.now()}`, userId: req.user.id, customerName: req.user.name, custom: req.body.custom, items: req.body.items || [], delivery: req.body.delivery || {}, total: req.body.total || 26.5, status: "Order Received", createdAt: new Date().toISOString() };
  orders.unshift(order);
  inventory = inventory.map((item) => item.quantity > 0 ? { ...item, quantity: item.quantity - 1 } : item);
  if (mongoose.connection.readyState === 1) {
    Promise.all([
      MongoOrder.create({ externalId: order.id, userId: order.userId, customerName: order.customerName, custom: order.custom, items: order.items, delivery: order.delivery, total: order.total, status: order.status, createdAt: order.createdAt }),
      ...inventory.map((item) => MongoInventory.updateOne({ externalId: item.id }, { category: item.category, name: item.name, quantity: item.quantity }, { upsert: true })),
    ]).catch((error) => console.warn("MongoDB write failed:", error.message));
  }
  res.status(201).json(order);
});

app.patch("/api/orders/:id/status", auth(), (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ message: "Admin access required" });
  const stages = ["Order Received", "In Kitchen", "Sent to Delivery"];
  if (!stages.includes(req.body.status)) return res.status(400).json({ message: "Invalid order status" });
  const order = orders.find((item) => item.id === req.params.id);
  if (!order) return res.status(404).json({ message: "Order not found" });
  order.status = req.body.status;
  if (mongoose.connection.readyState === 1) MongoOrder.updateOne({ externalId: order.id }, { status: order.status }).catch(() => undefined);
  res.json(order);
});

app.get("/api/inventory", auth(), (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ message: "Admin access required" });
  res.json(inventory);
});

app.patch("/api/inventory/:id", auth(), (req, res) => {
  if (!req.user.isAdmin) return res.status(403).json({ message: "Admin access required" });
  const quantity = Number(req.body.quantity);
  if (!Number.isInteger(quantity) || quantity < 0) return res.status(400).json({ message: "Quantity must be zero or greater" });
  const item = inventory.find((entry) => entry.id === req.params.id);
  if (!item) return res.status(404).json({ message: "Inventory item not found" });
  item.quantity = quantity;
  if (mongoose.connection.readyState === 1) MongoInventory.updateOne({ externalId: item.id }, { quantity }).catch(() => undefined);
  res.json(item);
});

cron.schedule("0 * * * *", async () => {
  const lowStock = inventory.filter((item) => item.quantity < LOW_STOCK_THRESHOLD);
  if (!lowStock.length) return;
  if (process.env.ADMIN_EMAIL && process.env.SMTP_HOST) {
    try {
      const transporter = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
      await transporter.sendMail({ from: process.env.SMTP_USER, to: process.env.ADMIN_EMAIL, subject: "Forno low-stock alert", text: lowStock.map((item) => `${item.name}: ${item.quantity}`).join("\n") });
    } catch (error) { console.warn("Low-stock email failed:", error.message); }
  } else {
    console.log("Low-stock alert:", lowStock.map((item) => `${item.name}: ${item.quantity}`).join(", "));
  }
});

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(__dirname, "../client/dist");
app.use(express.static(dist));
app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));

const port = process.env.PORT || 3001;
app.listen(port, () => console.log(`Forno server running at http://localhost:${port}`));
