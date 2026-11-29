# Event Registration

Free, open-source event registration with QR code tickets, automatic emails, and a check-in scanner.

One copy of this app runs **one event**. You host your own copy for free on Cloudflare, and you can reuse it for your next event.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/EgianCeazar/event-registration)

| Registration form | QR ticket | Check-in scanner |
|---|---|---|
| ![Registration form](docs/screenshots/2-registration-form.png) | ![QR ticket](docs/screenshots/3-ticket.png) | ![Check-in scanner](docs/screenshots/4-check-in-scanner.png) |

![Organizer dashboard](docs/screenshots/5-dashboard.png)

## What it does

- **Attendees** fill in a form and get a QR code ticket on screen and by email.
- **Door staff** open a link on their phone and scan tickets with the camera. There is no app to install and no password to type.
- **You** see who registered and who showed up, live.

Also included: capacity limit, walk-ins, CSV export, a printable QR poster, your own theme color, and a "start a new event" button.

## Set it up in 3 steps

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and a free [GitHub account](https://github.com/signup). No credit card and no coding.

### 1. Click the button

Click **Deploy to Cloudflare** at the top of this page and follow the screens. Cloudflare copies this project to your GitHub, creates the database, and puts your site online. Keep the default settings.

When it finishes, you get a link like `https://event-registration.yourname.workers.dev`.

### 2. Open your site and set it up

Go to `your-link/admin`. The first visit shows a setup page:

![Setup page](docs/screenshots/1-setup.png)

Choose an admin password and type your event details. That's it: your registration page is live.

> Do this right after deploying. Whoever opens `/admin` first gets to choose the password.

### 3. Connect your Gmail (so tickets get emailed)

On the dashboard, the **Ticket emails** section walks you through it:

1. Turn on 2-Step Verification on your Google account.
2. Create an [app password](https://myaccount.google.com/apppasswords).
3. Paste it into the dashboard and click **Connect and send a test**.

If the test email arrives, you're done. If you skip this step, the site still works: attendees see their QR ticket on screen and can download it.

## Running your event

1. **Invite people.** Copy your site link from the dashboard, or open the **QR poster** and show it on a screen.
2. **Check people in.** Click **Turn on scanner link** and send that link to your door staff. They open it and scan.
3. **Walk-ins.** Click **Add attendee** to register someone at the door.
4. **After the event.** Click **Turn off** on the scanner link and **Export CSV** for your attendance list.

The scanner shows green for a valid ticket, orange if it was already used, and red if it isn't valid.

For your next event, open **Start a new event** at the bottom of the dashboard. It downloads your attendee list, clears it, and keeps your email and theme settings.

## What it costs

Nothing, within these free limits:

| Limit | Free amount |
|---|---|
| Cloudflare requests | 100,000 a day |
| Database writes | 100,000 rows a day |
| Database size | 5 GB |
| Gmail sending | About 500 emails a day |

That covers events with a few hundred attendees a day. For more email, use another provider under **Not using Gmail?** in the dashboard.

## Questions

**I forgot my admin password.**
In the Cloudflare dashboard, open **Storage & Databases → D1 →** your database **→ Console** and run:

```sql
DELETE FROM settings WHERE key = 'admin';
```

Then open `/admin` to choose a new password. Your attendees are kept.

**Can I use my own domain?**
Yes. In the Cloudflare dashboard, open your Worker, go to **Settings → Domains & Routes**, and add a custom domain.

**Where is my attendees' data?**
In the database inside your own Cloudflare account. Nobody else can see it, including the author of this project.

**Is the Gmail app password safe?**
It is saved in your own Cloudflare database and is never shown again or sent anywhere except Gmail. You can remove it with **Disconnect**, or delete the app password in your Google account at any time.

**Emails go to Spam.**
That's common for a new sender. The ticket page always shows the QR code, so nobody is locked out.

**The camera doesn't start.**
Allow camera access in the browser. Door staff can also type the ticket ID, or use a USB barcode scanner.

## For developers

Requires Node.js 20 or newer.

```bash
npm install
npm run dev      # run locally at http://localhost:8787 with a local database
npm test         # run the end-to-end API tests
npm run deploy   # deploy from your computer instead of the button
```

For `npm run deploy`, run `npx wrangler login` first. The database is created automatically.

### How it's built

| Part | Tool |
|---|---|
| Hosting and backend | Cloudflare Workers (plain JavaScript, no framework) |
| Database | Cloudflare D1 (SQLite) |
| Pages | Static HTML, CSS, and JavaScript in `public/` |
| QR codes | [`uqr`](https://github.com/unjs/uqr) plus a small PNG encoder in `src/qr.js` |
| Scanner | [`qr-scanner`](https://github.com/nimiq/qr-scanner) |
| Email | SMTP sent straight from the Worker (`src/mail.js`) |

```
src/index.js     API routes
src/schema.js    database tables (created automatically on first run)
src/auth.js      admin password and login sessions
src/qr.js        QR code to PNG
src/mail.js      ticket email and SMTP client
public/          the pages
test/            end-to-end tests
```

### Database

```sql
settings  (key PK, value)          -- admin password hash, session key, email settings
event     (id PK CHECK (id = 1),   -- exactly one row
           title, starts_at, venue, description, organizer, accent,
           capacity, is_open, scan_token, created_at)
attendees (ticket_id PK,           -- the text inside the QR code
           full_name, email UNIQUE, organization, contact_no, registered_at,
           source, email_status, email_error, checked_in, checkin_time)
```

### Design notes

- **Fast.** Pages are static files. Registering and scanning each take one database round trip. QR images are about 300 bytes and are made in memory.
- **Safe with many users at once.** The capacity check is inside the insert statement, so two people can't take the last seat. Check-in uses `UPDATE ... WHERE checked_in = 0`, so only one scanner can check in a ticket.
- **Secure.** The admin password is stored as a salted PBKDF2 hash. Login locks for a minute after 5 wrong tries. All SQL uses bound parameters. A Content-Security-Policy blocks injected scripts. Ticket IDs are random with about 10^15 possibilities. Turning the scanner link off locks out every device using it.

Developers can set `SMTP_USER` and `SMTP_PASSWORD` (and optionally `SMTP_HOST`, `SMTP_PORT`, `FROM_EMAIL`) as Cloudflare secrets instead of using the dashboard. Secrets take priority.

## License

[MIT](LICENSE). Free to use, change, and share.

Third-party licenses are listed in [NOTICE.md](NOTICE.md).
