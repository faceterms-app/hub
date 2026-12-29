# FaceTerms Hub

The FaceTerms Hub: creators join with a form, brands search creators, creators edit their
terms, and an admin verifies Instagram ownership. Runs on Cloudflare Workers with a D1
(SQLite) database. The creator's lowest price never leaves the server.

## API

| Method and path | Who | What |
| --- | --- | --- |
| `POST /api/creators` | Anyone | Join. Returns `bio_code` (put it in your Instagram bio) and a secret `edit_token` |
| `GET /api/creators?category=&max_price=&platform=` | Anyone | Search verified creators (public terms only) |
| `GET /api/creators/<handle>/terms` | Anyone / owner | Public terms; with `Authorization: Bearer <edit_token>`, the owner sees full terms |
| `PUT /api/creators/<handle>/terms` | Owner | Change terms |
| `POST /api/admin/verify/<handle>` | Admin | Mark a creator verified |

## Run it on your laptop

```shell
npm install
npm test                 # 9 tests
echo 'ADMIN_TOKEN="local-admin"' > .dev.vars
npm run db:local         # create the local database
npm run dev              # http://localhost:8787
```

Needs Node.js 22 or newer. Licence: Apache-2.0.
