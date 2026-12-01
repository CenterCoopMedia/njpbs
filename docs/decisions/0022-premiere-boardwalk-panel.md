# 0022. Video editing panel

## Decision

A Premiere Pro panel reaches shared video through the staff content API.
Pairing, desktop sessions, source access and upload admission are checked on
the server. The panel sends file names, not local paths, and diagnostic reports
redact local paths, URLs and tokens.

## Why

Editors work in Premiere, so the panel brings shared footage to them. Uploads
use parts the server signs, so the panel never holds storage credentials, and a
server-side session lets a desktop be revoked without touching it.

## Options considered

- Direct storage access from the panel. Not chosen: it would put storage
  credentials on editors' machines.
