# CivicSetu — Community-Verified Civic Accountability Platform (Fixed Complete Edition)

Full-stack CivicSetu web application (`frontend/`, `backend/`, `database/`) with **real Supabase PostgreSQL user registration, session/logout tracking, concurrency-safe `CIV-2026-XXXXXX` complaint IDs, live complaint tracking, and SHA-256 audit ledger**.

---

## Project Structure

```text
civicsetu/
├── frontend/
│   ├── index.html                           # Upgraded CivicSetu UI (all 12 views preserved)
│   └── js/api-sync.js                       # Reliable API client (login, logout, CIV IDs, live sync)
├── backend/
│   ├── server.js                            # Express REST API + serves frontend at http://localhost:3000
│   ├── db.js                                # PostgreSQL connection pool with Supabase SSL
│   ├── initDb.js                            # Non-destructive schema + migrations runner
│   ├── services/validation.js               # Strict user name/phone/role & CIV ID validation
│   ├── test/integration.test.js             # Automated verification tests (npm test)
│   ├── package.json
│   └── .env.example
├── database/
│   ├── schema.sql                           # Complete non-destructive PostgreSQL schema
│   ├── migrations/
│   │   ├── 001_fix_users_and_constraints.sql
│   │   └── 002_complaint_sequence_and_columns.sql
│   └── supabase_verification.sql            # Mandatory Supabase verification SQL queries
├── render.yaml                              # Render hosting configuration
└── README.md
```

---

## Step 1: Supabase SQL Setup (Run Once in Supabase SQL Editor)

1. Open your Supabase Dashboard → **SQL Editor** → **New query**.
2. Copy and run **`database/schema.sql`**.
3. Copy and run **`database/migrations/001_fix_users_and_constraints.sql`**.
4. Copy and run **`database/migrations/002_complaint_sequence_and_columns.sql`**.
5. Click **Connect** (top of Supabase dashboard) → **Session pooler** → copy the PostgreSQL URI:
   ```text
   postgresql://postgres.YOUR_REF:YOUR_PASSWORD@aws-0-ap-south-1.pooler.supabase.com:5432/postgres
   ```
   *(Replace `YOUR_PASSWORD` with your actual Supabase database password — remove any `[` `]` brackets.)*

---

## Step 2: Local Setup on Windows + VS Code (No Live Server Needed)

1. Install **Node.js (v18+ LTS)** from [nodejs.org](https://nodejs.org) if not installed.
2. Unzip **`CivicSetu_FIXED_COMPLETE.zip`** and open the `civicsetu` folder in **VS Code**.
3. Open a VS Code Terminal (`Ctrl + ~`) and run:
   ```powershell
   cd backend
   npm install
   copy .env.example .env
   ```
4. Open **`backend/.env`** in VS Code and paste your Supabase Session Pooler URI into `DATABASE_URL=`.
5. Run the database migrations & automated tests:
   ```powershell
   npm run migrate
   npm test
   ```
6. Start the server:
   ```powershell
   npm start
   ```
7. Open **Chrome** and visit **`http://localhost:3000`** (Express serves both the website and `/api/*` backend—do **not** use VS Code Live Server).
8. Verify database connection at **`http://localhost:3000/api/health`** → should return:
   ```json
   {"status":"ok","database":"connected"}
   ```

---

## Step 3: Deploy Public Shareable Link on Render

1. Push the contents of `civicsetu/` (`frontend/`, `backend/`, `database/`, `render.yaml`, `README.md`) to your GitHub repo (`MahenGedam/CivicSetu`). Never commit `backend/.env`.
2. In **Render** → your Web Service → **Settings**:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. In **Render → Environment**:
   - Add **`DATABASE_URL`** = your Supabase Session Pooler URI (with real password, no square brackets).
4. Click **Manual Deploy → Deploy latest commit**.
5. Open **`https://YOUR-APP.onrender.com/api/health`** to confirm `{"status":"ok","database":"connected"}`.

---

## Step 4: Verify Data in Supabase

After logging in as a Citizen (e.g., **Rahul Sharma**) and submitting a complaint, open **`database/supabase_verification.sql`** and run each query in Supabase **SQL Editor** to confirm:
- Real citizen names and mobile numbers appear in `public.users` (no `Citizen`/`Guest`/`User` placeholders, zero duplicates).
- Unique `CIV-2026-000001` IDs appear in `public.tickets` (zero duplicate complaint IDs).
- `LOGIN`, `COMPLAINT_REGISTERED`, and `LOGOUT` events appear in `public.user_activities`.

---

## Production OTP Note

The citizen login screen uses an on-screen **demo OTP** for hackathon testing. Before real-world public deployment, connect an external SMS OTP provider (such as **Twilio Verify**, **MSG91**, or **Firebase Phone Auth**) in `backend/server.js` so OTPs are generated and verified server-side.


## Citizen email OTP setup (Supabase Auth)
1. Run `database/migrations/003_supabase_email_otp.sql` in the Supabase SQL Editor.
2. In `frontend/js/supabase-config.js`, replace the URL and publishable/anon key placeholders with values from Supabase Project Settings → API. This key is public by design; never use a service-role/secret key in the browser.
3. In Render environment variables, add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (same project). Keep the existing `DATABASE_URL`.
4. Deploy the GitHub changes. Citizen registration sends and verifies email OTP through Supabase Auth; officer/senior login remains separate.

## Accountability module

Open /accountability.html. Set EMPLOYEE_CODE, SENIOR_CODE, COMMISSIONER_CODE (long, different, secret) and optionally GEMINI_API_KEY. No SMS or push is connected. AI only flags photos; officers decide.

## Security setup (required after this update)
1. In `backend/`, run `node set-passcodes.js`. Old staff passcodes no longer work.
2. Add the printed `STAFF_PASSCODES` line to Render and `backend/.env`.
3. Set new, long `EMPLOYEE_CODE`, `SENIOR_CODE`, `COMMISSIONER_CODE` values.
4. Deploy. Everyone signs in again.
5. Optional test (disposable database only): `node test/security.test.js`

## Solved-complaint notifications
When staff mark a complaint solved, the citizen who reported it sees a message on the bell icon (checked every 20 seconds while the site is open). Tapping the bell asks for permission to show browser pop-ups, where the browser supports it. No email or SMS is sent. The database table is created on server start by `database/migrations/006_notifications.sql`.
