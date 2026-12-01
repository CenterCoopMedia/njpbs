# NJ Spotlight header donation link

The native WordPress theme comments out the Donate button in
`helpers/spotlight-masthead.php`. This patch restores that button immediately
after Subscribe, with the existing red style and heart icon. It uses the
[NJ Spotlight donation campaign](https://donor360.pbs.org/donation/?campaign=nj-spotlight-donation-page&station_id=63b643e1-1a13-4dd9-9bab-ff6f7527715f)
that NJ PBS audience and marketing requested.
The CMS donation fields, hamburger menu and footer remain unchanged.

This package applies to the NJ Spotlight WordPress theme. The Astro build and
Boardwalk do not install it. Source approval, merge and production installation
are separate steps. Track installation and public verification in
[issue 883](https://github.com/CenterCoopMedia/njpbs/issues/883).

## Installation

After production authorization, confirm the active theme helper still matches
the patch context and save a backup outside the public web root. From the active
`nj-spotlight` theme directory, dry-run the patch before applying it:

```sh
patch --dry-run -p1 < /path/to/masthead-donate.patch
patch -p1 < /path/to/masthead-donate.patch
php -l helpers/spotlight-masthead.php
```

Read back the saved helper. Verify the ordinary homepage and an article at
desktop and phone widths. Confirm Donate follows Subscribe, keeps the native
red background, and opens the NJ PBS donation form in a new tab. Check keyboard
focus and horizontal overflow. Account for page caches before reporting that
the change is live.
