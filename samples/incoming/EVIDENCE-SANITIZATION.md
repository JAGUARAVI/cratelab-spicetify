# Evidence snapshot sanitization

The `licenses/` and `licenses/evidence/` folders contain point-in-time HTML
snapshots of public source pages used to verify licences. Before committing,
client-side tokens embedded in those pages were replaced with `[REDACTED]`:

- Mapbox public access tokens (`mapboxgl.accessToken`).
- Django CSRF form values (`csrfmiddlewaretoken`).

No page text, title, author, licence statement, date or source URL was changed.
The snapshots remain evidence of the licence terms at capture time; the
redactions only remove unrelated client tokens.
