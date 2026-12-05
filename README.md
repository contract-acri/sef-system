# SEF — ACRI Secure Exchange of Files (Google edition)

**https://sef.acriindia.org.in** runs entirely on Google and GitHub, with no Cloudflare database or Worker:

| Part | Where |
|---|---|
| Website | **GitHub Pages**, the files in this repository |
| Server | **Google Apps Script** web app (`apps-script/Code.gs`) |
| Database | The **Google Sheet** the script is attached to, one tab per table: Users, Messages, Recipients, Files, Parts, Access, Identity checks, Sessions, Tokens, Audit |
| Encrypted files | **Google Drive**, in the folder *SEF Storage (encrypted — do not edit)*, with one sub-folder per message |
| Identity photos | **Google Drive**, *SEF Storage / Identity checks* (only the sender and admins can see them in SEF) |
| Emails | **Zoho CPaaS** from `sef@journals.acriindia.org` |

Every file, file name and message body is encrypted in the sender's browser with AES-256-GCM before upload. Drive and the Sheet only ever hold scrambled data. The key travels in the link after `#`, which browsers never send to any server.

> 🔒 Secrets (PEPPER, MAIL_TOKEN) live only in the Apps Script **Script properties**. Never put them in this repository; it is public on GitHub Pages.

## Set up the Google side (about 10 minutes)

Use the same Google Sheet whose web-app URL is already in `js/config.js`, so that URL keeps working.

1. **Paste the code.** In the Sheet, go to **Extensions → Apps Script**, delete everything in `Code.gs`, paste in `apps-script/Code.gs`, and click **Save**.
2. **Add the settings.** Open ⚙️ **Project Settings → Script properties** and add:

   | Property | Value |
   |---|---|
   | `PEPPER` | a long random string, at least 32 characters (keep it private; never change it after launch) |
   | `MAIL_TOKEN` | `Zoho-enczapikey ` followed by your Zoho CPaaS send-mail token |
   | `ADMIN_EMAIL` | the email you will sign in with as the first administrator |
   | `ADMIN_NAME` | your name, as recipients should see it |
   | `DIGEST_TO` | *(optional)* emails for the daily 8 AM summary, comma-separated |

   You can delete the old `SEF_SECRET` property; it isn't used any more.
3. **Run setup.** Choose `setup` in the function list and click **Run**. Allow the permissions it asks for: Sheets, Drive, external requests (for email), and triggers. This creates the tabs, the Drive folders, you as admin, an hourly clean-up and the daily summary.
4. **Publish the new version.** Go to **Deploy → Manage deployments**, click ✏️ on the existing deployment, set **Version: New version**, and click **Deploy**. Check that it says **Execute as: Me** and **Who has access: Anyone**. The `/exec` URL stays the same.

## Put the website on GitHub Pages

1. Replace the contents of the `contract-acri/sef-system` repository with the files in this folder.
2. In the repo, go to **Settings → Pages → Deploy from a branch → `main` / root**.
3. In the DNS for `acriindia.org.in`, add a **CNAME** record: `sef` → `contract-acri.github.io`. If the domain's DNS is on Cloudflare, set it to *DNS only* (grey cloud).
4. Back in **Settings → Pages**, check that the custom domain shows `sef.acriindia.org.in`, then tick **Enforce HTTPS** once it's available.

If the web-app URL ever changes, edit only `js/config.js`.

## What it does
- **Senders** (approved in the Administration tab) write a message to named people, choose **Work file** or **Confidential**, attach files or photos, and send.
- **Each person** gets a personal email and link with their email locked in. They confirm it with an 8-character Secure Token, either by typing it or with the *Validate Email* button. They then share their **location** and take a **live photo in a round frame**. Black, dark, covered or blank photos are cancelled.
- **Confidential** messages are view-only and can't be downloaded. Each person gets 1–5 views per photo, each view is timed, the photo shows only while they press and hold, it carries a red watermark, the identity check is repeated every 15 minutes, and the message expires within 7 days.
- **The sender's Access record** shows each person's round photo, their location on a map, the time, and the full activity log.
- **Withdraw** moves the message's Drive folder to the bin straight away. Expired messages are cleared every hour, and identity photos and locations are deleted 30 days after a message ends.

## Honest limits of the Google version
- **Speed:** each request to Apps Script takes about 1–3 seconds. Files travel in 4 MB encrypted pieces, three at a time, so a 100 MB file takes roughly 1–3 minutes each way. The limit is **300 MB per file** and **1 GB per message** (change `CFG` in `Code.gs` if needed).
- **Google quotas** apply to the account that owns the script. Free Gmail accounts have lower daily limits than Google Workspace accounts: about 30 requests can run at the same time, and there's a daily cap on outgoing requests for email. Files count against that account's Drive storage.
- **No IP address:** Google doesn't give Apps Script the visitor's IP address, so the log and watermark use the identity check's location instead.
- **Security headers:** GitHub Pages can't send them, so the site sets a Content-Security-Policy in each page and refuses to load inside another site's frame.
- **Screenshots** can't be fully blocked by any website. The watermark, view limits and logs make leaks traceable instead.
- **Privacy law:** the location and photo are personal data. Recipients see a consent notice and the data is deleted after 30 days. Check the wording with ACRI's adviser for compliance with India's DPDP Act 2023.
