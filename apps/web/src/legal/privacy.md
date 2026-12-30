# Privacy policy

_Last updated: {{updated}}_

This policy explains what personal data RAWtisserie (rawtisserie.com) collects, why, where
it's kept and for how long, and what you can do about it. RAWtisserie has no ads, no
analytics and no trackers, and never sells or rents your data.

## Who we are

RAWtisserie is run by {{name}}, a private individual in {{country}}, who is the
controller of your personal data. Write to {{email}} about anything in this policy.
We follow the Swiss Federal Act on Data Protection and, for people in the European
Union, the GDPR.

## The public developer

The developer at rawtisserie.com/develop needs no account. A file you open there is
decoded, developed and exported inside your browser: it isn't uploaded, and we never see
it.

## What we keep, and why

**Your account.** Your email address, your display name, your password (stored only as a
salted scrypt hash, never in clear), when you signed up, the invitation you used and your
storage quota. We need them to give you an account (to perform our contract with you).

**Your library.** The original files you upload and everything they contain, including
their metadata (camera, lens, settings, date, and the GPS location if your camera
recorded one) and the people and places they show; their edits and history, versions,
ratings, flags, labels, tags, collections, descriptions, presets, styles, LUTs, saved
searches and export settings; what imports record (file names, sizes, dates and a hash of
each file), and the previews, focus maps and lighter copies of your RAW files (for Fast
mode) we compute from your photos, and the depth and sky maps (how far each part of a photo
is, and how likely it is to be sky, for masks that select by distance or the sky) AI models
estimate from a photo the first time one of its edits needs them, in your browser (which then sends the map to our server, to keep with
the photo) or else on our server: your photos aren't sent anywhere for it. When you denoise a photo, the app sends its result to
our server, which keeps it with the photo for your other devices and exports, until it
goes unused for six months or you delete the photo. For search by description, our server also computes
from each photo's preview a list of numbers that summarises what it shows (an embedding,
made by an AI model that runs on our server: your photos aren't sent anywhere), and does
the same with the words you search for, which it keeps in memory only. After you delete a photo for good, we keep only its file's hash, so
that a later import can skip it. We keep all this to provide the library you asked for
(contract).

**Sharing and connections.** The shares you make (the photos they show, the accounts
they're for, and links, stored only as hashes), the other RAWtisserie servers you connect
and the AI assistants or applications you sign in (their names and access tokens, stored as
hashes). Contract.

**Your session.** One cookie, “rawtisserie_session”, keeps you signed in for up to 30
days. It's strictly necessary for the service, so it needs no consent, and we set no other
cookie.

**Technical data.** Our server's logs record requests (the address asked for, the time,
and your IP address). Limits against abuse count requests per account and per IP address,
in memory, for an hour at most. We keep them to secure the service and keep it running
(our legitimate interest).

**Invitation requests.** If you ask for an invitation, the form you fill in is a Google
Form: Google keeps your answers and email address for us, under Google's terms. We use
them only to decide on and send invitations.

**In your browser.** To open photos faster, the app keeps copies of originals you've
opened (and their denoising), and your settings and preferences, in your browser's storage. They stay on your device:
signing out removes the originals.

## Where it's kept

Everything is stored by OVHcloud, a French company, in its data centres in France: the
server and its database in Gravelines, the files in Object Storage there, and backup copies
in France too. It's administered from Switzerland, which the European Union recognises as
protecting personal data as well as it does. It isn't transferred anywhere else, except
invitation requests (Google, see above).

Nobody else receives your data, unless you send it:

- **Shares.** Accounts you share with see what the share shows; anyone with a share's link
  does too, so give links only to people you trust. Shares never show photos' locations.
- **AI assistants.** An assistant you connect (through the built-in MCP server) reads and
  changes your library as you ask it to, and its provider receives what it reads, under
  that provider's terms.
- **Other servers.** Photos you send to another RAWtisserie server, or that it pulls from
  here with an access token you made for it, are then kept by that server's operator, with
  the settings that go with them (presets and styles, LUTs, tags, saved searches) as you
  chose for that connection. Revoking the token stops it.
- **The law.** We'd disclose data if the law required it.

## How long

- Your account and library: until you delete them. Photos you delete stay in the trash for
  30 days, then are deleted for good.
- After a deletion (a photo, or your whole account): backup copies of the database are
  kept for 30 days and of original files for 60 days, then expire.
- Server logs: 14 days.
- Sessions: 30 days, or until you sign out.
- Invitation requests: until we've answered them.

## Your rights

You may ask us for a copy of your data, to correct it, to delete it, to restrict or object
to what we do with it, and to receive the data you gave us in a portable form. Much of it
you can do yourself: edit your library, download your originals and exports, send your
whole library to another RAWtisserie server, and delete your account (Settings › Account ›
Delete account), which deletes everything in it. For anything else, write to {{email}}; we
answer within a month.

If you think we mishandle your data, you can also complain to the data protection authority
of the country where you live or work.

## Children

You must be 16 or older to have an account.

## Security

Connections are encrypted (HTTPS), passwords are hashed, links and tokens are stored as
hashes, and access to the servers is restricted. No system is perfectly secure: if a breach
put your data at risk, we would tell you and the authorities as the law requires.

## Changes

We'll update this policy as the service changes, and tell you in the app or by email
before a significant change takes effect. The date at the top says when it last changed.
