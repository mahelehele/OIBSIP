# Forno — Pizza Delivery Full-Stack Application

An OIBSIP Level 3 Web Development project with a React user interface and Express API.

## Features

- User registration and login with bcrypt password hashing and JWT sessions
- Email-verification and password-reset API flows
- Separate admin login
- Five pizza bases, five sauces, cheese choices, and multi-select vegetables
- Order summary and Razorpay test-mode checkout integration
- Real-time order status polling between customer and admin views
- Inventory management and automatic stock decrement
- Hourly low-stock alerts with Nodemailer and a configurable threshold
- MongoDB persistence when a connection string is configured
- Responsive desktop and mobile design
- Searchable and category-filtered pizza menu
- Saved pizzas with persistent favorites
- Shopping cart, delivery address, kitchen notes, and tip selection
- Dynamic custom-pizza pricing
- Live kitchen status tracking and admin revenue analytics

## Run locally

```bash
npm install
npm install --prefix client
npm install --prefix server
npm run dev
```

Open `http://localhost:5173`.

Demo admin login:

- Email: `admin@forno.test`
- Password: `admin123`

Create a normal account through the registration tab to place and track orders.

## MongoDB and email configuration

Copy `server/.env.example` to `server/.env` and replace the placeholders.

- `MONGODB_URI` enables persistent MongoDB storage.
- `LOW_STOCK_THRESHOLD` controls the threshold used by the hourly cron job.
- `ADMIN_EMAIL`, `SMTP_*` enable low-stock email notifications.
- `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` enable the real Razorpay test checkout. Without them, the demo checkout clearly identifies itself as a local test payment.

## Submission media

Place application screenshots in `screenshots/`. The repository folder follows the required `OIBSIP/WebDev-L3-PizzaDelivery/` naming format.

## Image credits

The menu photography is stored locally under `client/public/images/` and sourced from Wikimedia Commons:

- `margherita.jpg`: Wikimedia Commons, "Eq it-na pizza-margherita sep2005"
- `hot-honey.jpg`: Wikimedia Commons, "L&B Spumoni Gardens pizza"
- `garden.jpg`: Wikimedia Commons, "Pizza basil"
