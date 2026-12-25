import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const API = "/api";
const LOW_STOCK_DISPLAY = 20;

async function api(path, options = {}) {
  const token = localStorage.getItem("forno-token");
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || "Something went wrong");
  return data;
}

function Logo() {
  return <div className="brand"><span className="brand-mark">F</span><span>FORNO</span></div>;
}

function App() {
  const [view, setView] = useState("menu");
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem("forno-user") || "null"));
  const [menu, setMenu] = useState([]);
  const [builder, setBuilder] = useState({ base: "Classic Hand Tossed", sauce: "Tomato Basil", cheese: "Mozzarella", vegetables: ["Bell Peppers", "Mushrooms"] });
  const [orders, setOrders] = useState([]);
  const [inventory, setInventory] = useState([]);
  const [toast, setToast] = useState("");
  const [menuQuery, setMenuQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("All");
  const [favorites, setFavorites] = useState(() => JSON.parse(localStorage.getItem("forno-favorites") || "[]"));
  const [cart, setCart] = useState(() => JSON.parse(localStorage.getItem("forno-cart") || "[]"));
  const [analytics, setAnalytics] = useState(null);
  const [delivery, setDelivery] = useState({ address: "", note: "", tip: "0" });

  useEffect(() => {
    api("/menu").then(setMenu).catch(() => setMenu([]));
  }, []);

  async function login(e, admin = false) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      const data = await api(admin ? "/auth/admin/login" : "/auth/login", { method: "POST", body: JSON.stringify(Object.fromEntries(form)) });
      localStorage.setItem("forno-token", data.token);
      localStorage.setItem("forno-user", JSON.stringify(data.user));
      setUser(data.user);
      setView(admin ? "admin" : "menu");
      notify(admin ? "Admin session started" : "Welcome back");
      if (admin) loadInventory();
    } catch (err) { notify(err.message); }
  }

  async function register(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    try {
      const data = await api("/auth/register", { method: "POST", body: JSON.stringify(Object.fromEntries(form)) });
      localStorage.setItem("forno-token", data.token);
      localStorage.setItem("forno-user", JSON.stringify(data.user));
      setUser(data.user); setView("menu"); notify("Account created");
    } catch (err) { notify(err.message); }
  }

  function logout() {
    localStorage.removeItem("forno-token"); localStorage.removeItem("forno-user");
    setUser(null); setView("menu");
  }
  function notify(message) { setToast(message); setTimeout(() => setToast(""), 3000); }

  async function loadOrders() {
    try { setOrders(await api("/orders")); } catch (err) { notify(err.message); }
  }
  async function loadInventory() {
    try { setInventory(await api("/inventory")); } catch (err) { notify(err.message); }
  }
  async function loadAnalytics() {
    try { setAnalytics(await api("/analytics")); } catch (err) { notify(err.message); }
  }
  useEffect(() => {
    if (view === "orders") loadOrders();
    if (view === "admin") { loadInventory(); loadOrders(); loadAnalytics(); }
  }, [view]);

  useEffect(() => {
    if (!["orders", "admin"].includes(view)) return undefined;
    const interval = window.setInterval(() => {
      loadOrders();
      if (view === "admin") { loadInventory(); loadAnalytics(); }
    }, 3000);
    return () => window.clearInterval(interval);
  }, [view]);

  async function placeOrder(pizza) {
    if (!user) { setView("login"); notify("Please log in to order"); return; }
    const nextCart = [...cart, pizza || { id: "custom", name: "Custom Forno Pizza", price: calculateCustomPrice(builder) }];
    setCart(nextCart);
    localStorage.setItem("forno-cart", JSON.stringify(nextCart));
    setView("checkout");
  }

  function calculateCustomPrice(custom) {
    const base = custom.base.includes("Gluten") ? 18 : custom.base.includes("Thin") ? 15 : 16;
    const cheese = custom.cheese === "Burrata" ? 6 : custom.cheese === "Smoked Provolone" ? 5 : custom.cheese === "Vegan Cheese" ? 4 : 3;
    return base + cheese + custom.vegetables.length * 1.25;
  }

  const cartTotal = useMemo(
    () => cart.reduce((sum, item) => sum + Number(item.price || calculateCustomPrice(builder)), Number(delivery.tip || 0)),
    [cart, builder, delivery.tip]
  );

  function toggleFavorite(id) {
    const next = favorites.includes(id) ? favorites.filter((item) => item !== id) : [...favorites, id];
    setFavorites(next);
    localStorage.setItem("forno-favorites", JSON.stringify(next));
  }

  function removeCartItem(index) {
    const next = cart.filter((_, itemIndex) => itemIndex !== index);
    setCart(next);
    localStorage.setItem("forno-cart", JSON.stringify(next));
  }

  async function checkout() {
    if (!delivery.address.trim()) {
      notify("Add a delivery address");
      return;
    }
    try {
      const payment = await api("/payments/create", { method: "POST", body: JSON.stringify({ amount: Math.round(cartTotal * 100) }) });
      if (payment.provider === "razorpay") {
        if (!window.Razorpay) throw new Error("Razorpay checkout script could not load");
        await new Promise((resolve, reject) => {
          const checkout = new window.Razorpay({
            key: payment.key,
            amount: payment.order.amount,
            currency: payment.order.currency,
            name: "Forno",
            description: "Wood-fired pizza order",
            order_id: payment.order.id,
            handler: resolve,
          });
          checkout.on("payment.failed", () => reject(new Error("Payment failed")));
          checkout.open();
        }).then(async (details) => {
          await api("/payments/verify", { method: "POST", body: JSON.stringify(details) });
        });
      } else {
        await api("/payments/verify", { method: "POST", body: JSON.stringify({ success: true }) });
      }
      const order = await api("/orders", { method: "POST", body: JSON.stringify({ custom: builder, items: cart, total: cartTotal, delivery }) });
      setOrders((current) => [order, ...current]);
      setCart([]);
      localStorage.removeItem("forno-cart");
      setView("orders"); notify("Payment successful — order confirmed");
    } catch (err) { notify(err.message); }
  }

  async function updateStatus(id, status) {
    try {
      const updated = await api(`/orders/${id}/status`, { method: "PATCH", body: JSON.stringify({ status }) });
      setOrders((current) => current.map((item) => item.id === id ? updated : item));
    } catch (err) { notify(err.message); }
  }

  async function updateStock(id, quantity) {
    try {
      const updated = await api(`/inventory/${id}`, { method: "PATCH", body: JSON.stringify({ quantity: Number(quantity) }) });
      setInventory((current) => current.map((item) => item.id === id ? updated : item));
    } catch (err) { notify(err.message); }
  }

  return (
    <div className="app">
      <header>
        <button className="logo-button" onClick={() => setView("menu")}><Logo /></button>
        <nav>
          <button onClick={() => setView("menu")}>Menu</button>
          {user && !user.isAdmin && <button onClick={() => setView("orders")}>My Orders</button>}
          {user?.isAdmin && <button onClick={() => setView("admin")}>Admin</button>}
        </nav>
        {cart.length > 0 && <button className="cart-button" onClick={() => setView("checkout")}>Cart <span>{cart.length}</span></button>}
        {user ? <button className="user-button" onClick={logout}>{user.name} <span>Log out</span></button> : <button className="outline" onClick={() => setView("login")}>Sign in</button>}
      </header>

      {view === "menu" && (
        <>
          <section className="hero">
            <div>
              <p className="eyebrow">WOOD-FIRED • MADE DAILY</p>
              <h1>Fire made.<br /><em>Flavor found.</em></h1>
              <p className="hero-copy">Slow-fermented dough, blistered in 90 seconds, and topped with ingredients worth gathering around.</p>
              <button className="primary" onClick={() => setView("builder")}>Build your pizza <span>→</span></button>
            </div>
            <div className="pizza-visual" aria-label="Fresh wood-fired pizza">
              <img className="hero-photo" src="/images/margherita.jpg" alt="Fresh Margherita pizza" />
            </div>
          </section>
          <section className="menu-section">
            <div className="section-heading"><p>THE HOUSE MENU</p><h2>What we're firing tonight</h2></div>
            <div className="menu-tools">
              <label className="search-box"><span>⌕</span><input value={menuQuery} onChange={(event) => setMenuQuery(event.target.value)} placeholder="Search pizzas" /></label>
              <div className="category-tabs">
                {["All", "Classics", "Bold", "Garden"].map((category) => <button key={category} className={activeCategory === category ? "active" : ""} onClick={() => setActiveCategory(category)}>{category}</button>)}
              </div>
            </div>
            <div className="cards">
              {menu.filter((pizza, i) => {
                const category = i === 0 ? "Classics" : i === 1 ? "Bold" : "Garden";
                return activeCategory === "All" || category === activeCategory;
              }).filter((pizza) => pizza.name.toLowerCase().includes(menuQuery.toLowerCase()) || pizza.description.toLowerCase().includes(menuQuery.toLowerCase())).map((pizza, i) => <article className="card" key={pizza.id}>
                <button className={`favorite ${favorites.includes(pizza.id) ? "saved" : ""}`} onClick={() => toggleFavorite(pizza.id)} aria-label="Save pizza">{favorites.includes(pizza.id) ? "♥" : "♡"}</button>
                <div className={`card-pizza c${i}`} style={{ backgroundImage: `url('/images/${["margherita", "hot-honey", "garden"][i]}.jpg')` }} />
                <div className="card-copy"><h3>{pizza.name}</h3><p>{pizza.description}</p><div><strong>${pizza.price}</strong><button onClick={() => placeOrder(pizza)}>Add <span>+</span></button></div></div>
              </article>)}
            </div>
          </section>
        </>
      )}

      {view === "builder" && (
        <Builder builder={builder} setBuilder={setBuilder} price={calculateCustomPrice(builder)} onNext={() => placeOrder()} />
      )}
      {view === "checkout" && (
        <main className="checkout">
          <button className="back" onClick={() => setView("builder")}>← Back to builder</button>
          <h1>One last look</h1>
          <div className="checkout-grid">
            <section className="summary">
              <h2>Your pizza</h2>
              <div className="summary-pizza"></div>
              {Object.entries(builder).map(([key, value]) => <div className="summary-row" key={key}><span>{key}</span><strong>{Array.isArray(value) ? value.join(", ") : value}</strong></div>)}
              {cart.map((item, index) => <div className="cart-row" key={`${item.id}-${index}`}><span>{item.name}</span><strong>${Number(item.price || 0).toFixed(2)} <button onClick={() => removeCartItem(index)} aria-label={`Remove ${item.name}`}>×</button></strong></div>)}
              <label className="delivery-field">Delivery address<input value={delivery.address} onChange={(event) => setDelivery({ ...delivery, address: event.target.value })} placeholder="Street, suburb, city" required /></label>
              <label className="delivery-field">Kitchen note<input value={delivery.note} onChange={(event) => setDelivery({ ...delivery, note: event.target.value })} placeholder="Gate code or no contact" /></label>
              <label className="delivery-field">Driver tip<select value={delivery.tip} onChange={(event) => setDelivery({ ...delivery, tip: event.target.value })}><option value="0">No tip</option><option value="3">Tip $3</option><option value="5">Tip $5</option></select></label>
              <div className="total"><span>Total</span><strong>${cartTotal.toFixed(2)}</strong></div>
            </section>
            <section className="payment">
              <p className="eyebrow">SECURE TEST CHECKOUT</p><h2>Payment</h2>
              <label>Card number<input value="4111 1111 1111 1111" readOnly /></label>
              <div className="payment-row"><label>Expiry<input value="12/30" readOnly /></label><label>CVV<input value="123" readOnly /></label></div>
              <button className="primary full" onClick={checkout}>Pay ${cartTotal.toFixed(2)}</button>
              <small>Razorpay test mode — no real charge</small>
            </section>
          </div>
        </main>
      )}
      {view === "login" && <AuthPanel onLogin={login} onRegister={register} onAdmin={(e) => login(e, true)} />}
      {view === "orders" && <Orders orders={orders} onBack={() => setView("menu")} />}
      {view === "admin" && <Admin inventory={inventory} orders={orders} analytics={analytics} updateStock={updateStock} updateStatus={updateStatus} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function Builder({ builder, setBuilder, price, onNext }) {
  const options = {
    base: ["Classic Hand Tossed", "Thin Crust", "Gluten Free", "New York", "Whole Wheat"],
    sauce: ["Tomato Basil", "Spicy Arrabbiata", "Pesto", "White Garlic", "BBQ"],
    cheese: ["Mozzarella", "Burrata", "Vegan Cheese", "Smoked Provolone"],
  };
  const vegetables = ["Bell Peppers", "Mushrooms", "Red Onion", "Olives", "Cherry Tomatoes", "Spinach"];
  function toggleVegetable(value) {
    setBuilder((old) => ({ ...old, vegetables: old.vegetables.includes(value) ? old.vegetables.filter((v) => v !== value) : [...old.vegetables, value] }));
  }
  return <main className="builder">
    <p className="eyebrow">PIZZA LAB</p><h1>Build yours.</h1>
    {Object.entries(options).map(([key, values], section) => <section className="build-step" key={key}>
      <div className="step-number">0{section + 1}</div><div><h2>Choose a {key}</h2><div className="choices">{values.map((value) => <button className={builder[key] === value ? "selected" : ""} key={value} onClick={() => setBuilder({ ...builder, [key]: value })}>{value}</button>)}</div></div>
    </section>)}
    <section className="build-step"><div className="step-number">04</div><div><h2>Choose vegetables</h2><div className="choices">{vegetables.map((value) => <button className={builder.vegetables.includes(value) ? "selected" : ""} key={value} onClick={() => toggleVegetable(value)}>{value}</button>)}</div></div></section>
    <button className="primary full" onClick={onNext}>Review order <span>${price.toFixed(2)} →</span></button>
  </main>;
}

function AuthPanel({ onLogin, onRegister, onAdmin }) {
  const [tab, setTab] = useState("login");
  const [authMessage, setAuthMessage] = useState("");
  async function forgotPassword(e) {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("email");
    try {
      const response = await api("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
      setAuthMessage(response.message);
    } catch (error) { setAuthMessage(error.message); }
  }
  return <main className="auth">
    <section className="auth-art"><div className="auth-pizza"></div><blockquote>“The best dinners are the ones you build together.”</blockquote></section>
    <section className="auth-form">
      <Logo /><div className="auth-tabs"><button className={tab === "login" ? "active" : ""} onClick={() => setTab("login")}>Sign in</button><button className={tab === "register" ? "active" : ""} onClick={() => setTab("register")}>Register</button><button onClick={() => setTab("admin")}>Admin</button></div>
      {tab === "register" ? <form onSubmit={onRegister}><h1>Create account</h1><label>Full name<input name="name" required /></label><label>Email<input name="email" type="email" required /></label><label>Password<input name="password" type="password" minLength="8" required /></label><button className="primary full">Create account</button></form> :
        tab === "forgot" ? <form onSubmit={forgotPassword}><h1>Reset password</h1><p>Enter your account email.</p><label>Email<input name="email" type="email" required /></label><button className="primary full">Send reset instructions</button>{authMessage && <p role="status">{authMessage}</p>}</form> :
        <form onSubmit={tab === "admin" ? onAdmin : onLogin}><h1>{tab === "admin" ? "Admin portal" : "Welcome back"}</h1>{tab === "login" && <p>Sign in to track every fire-made order.</p>}<label>{tab === "admin" ? "Admin email" : "Email"}<input name="email" type="email" required /></label><label>Password<input name="password" type="password" required /></label>{tab === "login" && <button type="button" className="forgot-link" onClick={() => setTab("forgot")}>Forgot password?</button>}<button className="primary full">{tab === "admin" ? "Enter admin portal" : "Sign in"}</button></form>}
    </section>
  </main>;
}

function Orders({ orders, onBack }) {
  const stages = ["Order Received", "In Kitchen", "Sent to Delivery"];
  return <main className="orders"><button className="back" onClick={onBack}>← Back to menu</button><h1>Your orders</h1>{orders.length === 0 ? <div className="empty">No orders yet. Your first pizza is waiting.</div> : orders.map((order) => <article className="order" key={order.id}><div><p>ORDER #{order.id.slice(-6).toUpperCase()}</p><h2>{order.custom?.base || "House pizza"}</h2><small>{order.delivery?.address ? `Delivering to ${order.delivery.address}` : "Delivery details pending"}</small></div><div className="order-meta"><strong>${Number(order.total).toFixed(2)}</strong><span>Est. 25–35 min</span></div><div className="timeline">{stages.map((stage, i) => <div className={i <= stages.indexOf(order.status) ? "done" : ""} key={stage}><span>{i + 1}</span><small>{stage}</small></div>)}</div></article>)}</main>;
}

function Admin({ inventory, orders, analytics, updateStock, updateStatus }) {
  return <main className="admin">
    <div className="admin-heading"><div><p className="eyebrow">FORNO CONTROL</p><h1>Kitchen dashboard</h1></div></div>
    {analytics && <section className="metrics">
      <div><span>Net revenue</span><strong>${analytics.revenue.toFixed(2)}</strong></div>
      <div><span>Total orders</span><strong>{analytics.orderCount}</strong></div>
      <div><span>Average basket</span><strong>${analytics.averageOrder.toFixed(2)}</strong></div>
      <div><span>Low-stock items</span><strong>{analytics.lowStockCount}</strong></div>
    </section>}
    <section><h2>Inventory</h2><div className="inventory">{inventory.map((item) => <div className={`stock ${item.quantity < LOW_STOCK_DISPLAY ? "low" : ""}`} key={item.id}><span>{item.category}</span><h3>{item.name}</h3><label><input type="number" min="0" value={item.quantity} onChange={(e) => updateStock(item.id, e.target.value)} /> units</label></div>)}</div></section>
    <section><h2>Incoming orders</h2>{orders.length === 0 ? <div className="empty">No incoming orders.</div> : <div className="order-table">{orders.map((order) => <div className="order-row" key={order.id}><div><strong>#{order.id.slice(-6).toUpperCase()}</strong><small>{order.customerName} • ${Number(order.total).toFixed(2)}</small></div><select value={order.status} onChange={(e) => updateStatus(order.id, e.target.value)}>{["Order Received", "In Kitchen", "Sent to Delivery"].map((status) => <option key={status}>{status}</option>)}</select></div>)}</div>}</section>
  </main>;
}

createRoot(document.getElementById("root")).render(<App />);
